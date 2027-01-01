const JWKS_TTL_MS = 600_000;
const MS_PER_SEC = 1000;
const CLOCK_SKEW_SEC = 60;
const JWT_PARTS = 3;
const PAD_MOD = 4;
const PAD_OFFSET = 3;
const ZERO = 0;
const ONE = 1;
const TWO = 2;
const SHA_SHORT = 7;
const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_OIDC_JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";
const DEFAULT_OIDC_AUD = "https://fabric.ailau.org/_kernel/oidc/publish";
const RS256_ALGO = { hash: "SHA-256", name: "RSASSA-PKCS1-v1_5" };

const keyCache = new Map();

function resetAuthKeyCache() {
  keyCache.clear();
}

function readTrimmedString(value) {
  if (typeof value === "string") {
    return value.trim();
  }
  return "";
}

function b64urlToBytes(raw) {
  const padded = raw.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((raw.length + PAD_OFFSET) % PAD_MOD);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let idx = ZERO; idx < bin.length; idx += ONE) {
    out[idx] = bin.codePointAt(idx) ?? ZERO;
  }
  return out;
}

function decodeJsonSegment(segment) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(segment)));
}

function splitJwt(token) {
  if (typeof token !== "string") {
    throw new TypeError("missing jwt");
  }
  const parts = token.split(".");
  if (parts.length !== JWT_PARTS) {
    throw new Error("malformed jwt");
  }
  return { headerB64: parts[ZERO], payloadB64: parts[ONE], sigB64: parts[TWO] };
}

function readCachedKeys(jwksUrl) {
  const cached = keyCache.get(jwksUrl);
  if (cached && Date.now() - cached.at < JWKS_TTL_MS && cached.keys.length > ZERO) {
    return cached.keys;
  }
  return null;
}

function extractJwksKeys(body) {
  const { keys } = body;
  if (Array.isArray(keys)) {
    return keys;
  }
  return [];
}

async function fetchJwks(jwksUrl, fetchFn) {
  const cached = readCachedKeys(jwksUrl);
  if (cached !== null) {
    return cached;
  }
  const res = await fetchFn(jwksUrl);
  if (!res.ok) {
    throw new Error(`jwks fetch failed: ${String(res.status)}`);
  }
  const keys = extractJwksKeys(await res.json());
  keyCache.set(jwksUrl, { at: Date.now(), keys });
  return keys;
}

async function findJwkByKid(jwksUrl, kid, fetchFn) {
  const keys = await fetchJwks(jwksUrl, fetchFn);
  const jwk = keys.find((entry) => entry.kid === kid);
  if (!jwk) {
    throw new Error("unknown kid");
  }
  return jwk;
}

async function verifySignature(parts, jwksUrl, fetchFn) {
  const header = decodeJsonSegment(parts.headerB64);
  if (header.alg !== "RS256") {
    throw new Error("bad alg");
  }
  const jwk = await findJwkByKid(jwksUrl, header.kid, fetchFn);
  const key = await crypto.subtle.importKey("jwk", jwk, RS256_ALGO, false, ["verify"]);
  const data = new TextEncoder().encode(`${parts.headerB64}.${parts.payloadB64}`);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts.sigB64), data);
  if (!valid) {
    throw new Error("bad signature");
  }
}

function checkTimestamps(payload) {
  const now = Math.floor(Date.now() / MS_PER_SEC);
  if (typeof payload.exp !== "number" || payload.exp < now) {
    throw new Error("expired or missing exp");
  }
  if (typeof payload.nbf === "number" && payload.nbf > now + CLOCK_SKEW_SEC) {
    throw new Error("token not yet valid");
  }
}

function audienceMatches(rawAud, expectedAud) {
  if (Array.isArray(rawAud)) {
    return rawAud.includes(expectedAud);
  }
  return rawAud === expectedAud;
}

async function verifySignedPayload(token, jwksUrl, fetchFn) {
  const parts = splitJwt(token);
  await verifySignature(parts, jwksUrl, fetchFn);
  const payload = decodeJsonSegment(parts.payloadB64);
  checkTimestamps(payload);
  return payload;
}

function assertAccessClaims(payload, teamDomain, aud) {
  if (payload.iss !== `https://${teamDomain}`) {
    throw new Error("bad iss");
  }
  if (!audienceMatches(payload.aud, aud)) {
    throw new Error("bad aud");
  }
  const email = readTrimmedString(payload.email).toLowerCase();
  if (email === "") {
    throw new Error("missing email claim");
  }
  return email;
}

async function verifyAccessJwt(token, env, fetchFn = fetch) {
  const teamDomain = readTrimmedString(env.CF_ACCESS_TEAM_DOMAIN);
  const aud = readTrimmedString(env.CF_ACCESS_AUD);
  if (teamDomain === "" || aud === "") {
    throw new Error("access verifier not configured");
  }
  const payload = await verifySignedPayload(token, `https://${teamDomain}/cdn-cgi/access/certs`, fetchFn);
  const email = assertAccessClaims(payload, teamDomain, aud);
  return { email, payload };
}

function readExpectedOidcAud(env) {
  const configured = readTrimmedString(env.FABRIC_OIDC_AUD);
  if (configured !== "") {
    return configured;
  }
  return DEFAULT_OIDC_AUD;
}

function formatOidcAuthor(repository, sha) {
  if (typeof sha === "string" && sha.length >= SHA_SHORT) {
    return `oidc:${repository}@${sha.slice(ZERO, SHA_SHORT)}`;
  }
  return `oidc:${repository}`;
}

function assertOidcClaims(payload, expectedAud) {
  if (payload.iss !== GITHUB_OIDC_ISSUER || !audienceMatches(payload.aud, expectedAud)) {
    throw new Error("bad iss or aud");
  }
  const repository = readTrimmedString(payload.repository);
  if (repository === "") {
    throw new Error("missing repository");
  }
  if (payload.ref !== "refs/heads/main") {
    throw new Error("branch not allowed");
  }
  return repository;
}

async function verifyGitHubOidcJwt(token, env, fetchFn = fetch) {
  const payload = await verifySignedPayload(token, GITHUB_OIDC_JWKS_URL, fetchFn);
  const repository = assertOidcClaims(payload, readExpectedOidcAud(env));
  return {
    author: formatOidcAuthor(repository, payload.sha),
    payload,
    repository,
  };
}

function readCookieValue(cookieHeader, name) {
  const prefix = `${name}=`;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length).trim();
    }
  }
  return "";
}

function extractAccessToken(request) {
  const direct = readTrimmedString(request.headers.get("cf-access-jwt-assertion"));
  if (direct !== "") {
    return direct;
  }
  const cookie = readTrimmedString(request.headers.get("cookie"));
  if (cookie !== "") {
    return readCookieValue(cookie, "CF_Authorization");
  }
  return "";
}

function extractBearerToken(request) {
  const trimmed = readTrimmedString(request.headers.get("authorization"));
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return "";
  }
  return trimmed.slice("bearer ".length).trim();
}

export {
  DEFAULT_OIDC_AUD,
  extractAccessToken,
  extractBearerToken,
  resetAuthKeyCache,
  verifyAccessJwt,
  verifyGitHubOidcJwt,
};
