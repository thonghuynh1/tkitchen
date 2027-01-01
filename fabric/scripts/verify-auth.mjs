import { checkOidcPublishAccess, checkPublishAccess } from "../src/boot-policy.js";
import { resetAuthKeyCache, verifyAccessJwt } from "../src/boot-auth.js";
import assert from "node:assert/strict";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const RSA_MODULUS = 2048;
const MS_PER_SEC = 1000;
const FUTURE_SEC = 300;
const PAST_SEC = 60;
const PUB_EXPONENT_HI = 1;
const PUB_EXPONENT_MID = 0;
const PUB_EXPONENT_LO = 1;

function bytesToB64url(bytes) {
  let bin = "";
  for (const byte of bytes) {
    bin += String.fromCodePoint(byte);
  }
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function encodeJsonB64url(obj) {
  return bytesToB64url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function generateRsaPair() {
  const pair = await crypto.subtle.generateKey(
    {
      hash: "SHA-256",
      modulusLength: RSA_MODULUS,
      name: "RSASSA-PKCS1-v1_5",
      publicExponent: new Uint8Array([PUB_EXPONENT_HI, PUB_EXPONENT_MID, PUB_EXPONENT_LO]),
    },
    true,
    ["sign", "verify"],
  );
  const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, pubJwk: { ...pubJwk, alg: "RS256", kid: "test-k1", use: "sig" } };
}

async function signJwt(privateKey, payload) {
  const headerB64 = encodeJsonB64url({ alg: "RS256", kid: "test-k1", typ: "JWT" });
  const payloadB64 = encodeJsonB64url(payload);
  const input = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, input);
  return `${headerB64}.${payloadB64}.${bytesToB64url(new Uint8Array(sig))}`;
}

function fakeJwksFetch(pubJwk) {
  return async () => Response.json({ keys: [pubJwk] }, { status: HTTP_OK });
}

function accessTestEnv() {
  return {
    CF_ACCESS_AUD: "aud-fabric-prod",
    CF_ACCESS_TEAM_DOMAIN: "ailau-test.cloudflareaccess.com",
    FABRIC_OWNER_EMAIL: "owner@example.com",
    LOCAL_DEV: "false",
  };
}

async function verifyAccessValidAndSpoof(pair, fetchFn) {
  const env = accessTestEnv();
  const validJwt = await signJwt(pair.privateKey, {
    aud: ["aud-fabric-prod"],
    email: "owner@example.com",
    exp: Math.floor(Date.now() / MS_PER_SEC) + FUTURE_SEC,
    iss: "https://ailau-test.cloudflareaccess.com",
  });
  const ok = await verifyAccessJwt(validJwt, env, fetchFn);
  assert.equal(ok.email, "owner@example.com");
  const reqOk = new Request("https://fabric.ailau.org/_kernel/publish", {
    headers: { "cf-access-jwt-assertion": validJwt },
  });
  const pubOk = await checkPublishAccess(reqOk, env, fetchFn);
  assert.equal(pubOk.ok, true);
  const spoofReq = new Request("https://fabric.ailau.org/_kernel/publish", {
    headers: { "cf-access-authenticated-user-email": "owner@example.com" },
  });
  const spoofRes = await checkPublishAccess(spoofReq, env, fetchFn);
  assert.equal(spoofRes.status, HTTP_UNAUTHORIZED);
}

async function verifyAccessExpired(pair, fetchFn) {
  const now = Math.floor(Date.now() / MS_PER_SEC);
  const env = accessTestEnv();
  const expiredJwt = await signJwt(pair.privateKey, {
    aud: ["aud-fabric-prod"],
    email: "owner@example.com",
    exp: now - PAST_SEC,
    iss: "https://ailau-test.cloudflareaccess.com",
  });
  const expiredReq = new Request("https://fabric.ailau.org/_kernel/publish", {
    headers: { "cf-access-jwt-assertion": expiredJwt },
  });
  const expiredRes = await checkPublishAccess(expiredReq, env, fetchFn);
  assert.equal(expiredRes.status, HTTP_UNAUTHORIZED);
}

function oidcRequest(jwt) {
  return new Request("https://fabric.ailau.org/_kernel/oidc/publish", {
    headers: { authorization: `Bearer ${jwt}` },
  });
}

async function verifyOidcMainAndPolicy(pair, fetchFn, env) {
  const now = Math.floor(Date.now() / MS_PER_SEC);
  const mainJwt = await signJwt(pair.privateKey, {
    aud: "https://fabric.ailau.org/_kernel/oidc/publish",
    exp: now + FUTURE_SEC,
    iss: "https://token.actions.githubusercontent.com",
    ref: "refs/heads/main",
    repository: "thonghuynh1/aiNho",
    sha: "abcdef1234567890",
  });
  const allowRes = await checkOidcPublishAccess({ env, fetchFn, mount: "/memory", request: oidcRequest(mainJwt) });
  assert.equal(allowRes.ok, true);
  assert.equal(allowRes.author, "oidc:thonghuynh1/aiNho@abcdef1");
  const wrongMount = await checkOidcPublishAccess({ env, fetchFn, mount: "/", request: oidcRequest(mainJwt) });
  assert.equal(wrongMount.status, HTTP_FORBIDDEN);
}

async function verifyOidcFeatureBlocked(pair, fetchFn, env) {
  const now = Math.floor(Date.now() / MS_PER_SEC);
  const featJwt = await signJwt(pair.privateKey, {
    aud: "https://fabric.ailau.org/_kernel/oidc/publish",
    exp: now + FUTURE_SEC,
    iss: "https://token.actions.githubusercontent.com",
    ref: "refs/heads/feature/test",
    repository: "thonghuynh1/aiNho",
  });
  const featRes = await checkOidcPublishAccess({ env, fetchFn, mount: "/memory", request: oidcRequest(featJwt) });
  assert.equal(featRes.status, HTTP_UNAUTHORIZED);
}

async function verifyJwtAuth(baseUrl) {
  resetAuthKeyCache();
  const pair = await generateRsaPair();
  const fetchFn = fakeJwksFetch(pair.pubJwk);
  const oidcEnv = {
    FABRIC_OIDC_AUD: "https://fabric.ailau.org/_kernel/oidc/publish",
    FABRIC_OIDC_POLICY: JSON.stringify({ "thonghuynh1/aiNho": ["/memory"] }),
  };
  await verifyAccessValidAndSpoof(pair, fetchFn);
  await verifyAccessExpired(pair, fetchFn);
  await verifyOidcMainAndPolicy(pair, fetchFn, oidcEnv);
  await verifyOidcFeatureBlocked(pair, fetchFn, oidcEnv);
  const unauthOidc = await fetch(`${baseUrl}/_kernel/oidc/publish`, {
    body: JSON.stringify({ files: { "index.js": "" }, mount: "/memory" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(unauthOidc.status, HTTP_UNAUTHORIZED);
}

export { verifyJwtAuth };
