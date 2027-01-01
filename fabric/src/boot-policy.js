import { extractAccessToken, extractBearerToken, verifyAccessJwt, verifyGitHubOidcJwt } from "./boot-auth.js";

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const MEMORY_PREFIX = "/memory";
const TEAM_DEFAULT_MOUNTS = new Set(["/", "/projections", "/ui-kit"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null;
}

function parseJsonObjectEnv(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (isPlainObject(parsed)) {
      return parsed;
    }
    return {};
  } catch {
    return {};
  }
}

function readOwnerEmail(env) {
  const direct = env.FABRIC_OWNER_EMAIL;
  if (typeof direct === "string" && direct.trim() !== "") {
    return direct.trim().toLowerCase();
  }
  const fallback = env.AINHO_OWNER_EMAIL;
  if (typeof fallback === "string" && fallback.trim() !== "") {
    return fallback.trim().toLowerCase();
  }
  return "";
}

function defaultPolicyForMount(env, mount) {
  if (TEAM_DEFAULT_MOUNTS.has(mount)) {
    return { capability: null, visibility: "team" };
  }
  if (mount === MEMORY_PREFIX && env.AINHO_R2) {
    return { capability: "ainho-r2", visibility: "owner-only" };
  }
  return { capability: null, visibility: "owner-only" };
}

function readOverrideVisibility(override) {
  const { visibility } = override;
  if (visibility === "team" || visibility === "public") {
    return visibility;
  }
  return "owner-only";
}

function readOverrideCapability(override) {
  const { capability } = override;
  if (typeof capability === "string" && capability.trim() !== "") {
    return capability.trim();
  }
  return null;
}

function resolveMountPolicy(env, mount) {
  const table = parseJsonObjectEnv(env.FABRIC_MOUNT_POLICY);
  const override = table[mount];
  if (!isPlainObject(override)) {
    return defaultPolicyForMount(env, mount);
  }
  return {
    capability: readOverrideCapability(override),
    visibility: readOverrideVisibility(override),
  };
}

function isHostCapabilityAvailable(env, capability) {
  if (capability === "ainho-r2") {
    return Boolean(env.AINHO_R2);
  }
  return false;
}

function checkRequestedCapability(env, mount, requested) {
  if (typeof requested !== "string" || requested.trim() === "") {
    return { ok: true };
  }
  const wanted = requested.trim();
  const granted = resolveMountPolicy(env, mount).capability;
  if (granted !== wanted || !isHostCapabilityAvailable(env, wanted)) {
    return {
      error: `capability '${wanted}' is not granted to mount '${mount}' on this host`,
      ok: false,
      status: HTTP_FORBIDDEN,
    };
  }
  return { ok: true };
}

function readHeaderEmail(request) {
  const header = request.headers.get("cf-access-authenticated-user-email");
  if (typeof header !== "string") {
    return "";
  }
  return header.trim().toLowerCase();
}

function hasAccessJwtConfig(env) {
  const domain = env.CF_ACCESS_TEAM_DOMAIN;
  const aud = env.CF_ACCESS_AUD;
  return typeof domain === "string" && domain.trim() !== "" && typeof aud === "string" && aud.trim() !== "";
}

async function verifyHeaderAccessToken(request, env, fetchFn) {
  const token = extractAccessToken(request);
  if (token === "") {
    return { email: "", error: "missing access jwt" };
  }
  try {
    const verified = await verifyAccessJwt(token, env, fetchFn);
    return { email: verified.email, error: "" };
  } catch {
    return { email: "", error: "invalid access jwt" };
  }
}

async function resolveVerifiedEmail(request, env, fetchFn = fetch) {
  if (hasAccessJwtConfig(env)) {
    return verifyHeaderAccessToken(request, env, fetchFn);
  }
  if (env.LOCAL_DEV === "true") {
    return { email: readHeaderEmail(request), error: "" };
  }
  return { email: "", error: "access jwt verifier not configured" };
}

function isLocalBypass(request, env) {
  return request.headers.get("x-probe-enforce-auth") !== "1" && env.LOCAL_DEV === "true";
}

function checkOwnerEmail(email, owner) {
  if (email === "") {
    return { error: "unauthorized", ok: false, status: HTTP_UNAUTHORIZED };
  }
  if (owner !== "" && email !== owner) {
    return { error: "forbidden: owner-only mount", ok: false, status: HTTP_FORBIDDEN };
  }
  return { email, ok: true };
}

async function checkPublishAccess(request, env, fetchFn = fetch) {
  if (isLocalBypass(request, env)) {
    return { ok: true };
  }
  const { email } = await resolveVerifiedEmail(request, env, fetchFn);
  return checkOwnerEmail(email, readOwnerEmail(env));
}

function isOidcMountAllowed(env, repository, mount) {
  const policy = parseJsonObjectEnv(env.FABRIC_OIDC_POLICY);
  const allowed = policy[repository];
  return Array.isArray(allowed) && allowed.includes(mount);
}

function oidcErrorDetail(error) {
  if (error instanceof Error) {
    return error.message;
  }
  return "invalid oidc token";
}

async function checkOidcPublishAccess(args) {
  const token = extractBearerToken(args.request);
  if (token === "") {
    return { error: "missing bearer oidc token", ok: false, status: HTTP_UNAUTHORIZED };
  }
  try {
    const verified = await verifyGitHubOidcJwt(token, args.env, args.fetchFn);
    if (!isOidcMountAllowed(args.env, verified.repository, args.mount)) {
      return {
        error: `repo '${verified.repository}' is not allowed to publish mount '${args.mount}'`,
        ok: false,
        status: HTTP_FORBIDDEN,
      };
    }
    return { author: verified.author, ok: true, repository: verified.repository };
  } catch (error) {
    return { error: oidcErrorDetail(error), ok: false, status: HTTP_UNAUTHORIZED };
  }
}

function checkTeamEmail(email) {
  if (email === "") {
    return { error: "unauthorized", ok: false, status: HTTP_UNAUTHORIZED };
  }
  return { email, ok: true };
}

async function checkViewerAccess(request, env, mount) {
  if (isLocalBypass(request, env)) {
    return { ok: true };
  }
  const { visibility } = resolveMountPolicy(env, mount);
  if (visibility === "public") {
    return { ok: true };
  }
  const { email } = await resolveVerifiedEmail(request, env);
  if (visibility === "team") {
    return checkTeamEmail(email);
  }
  return checkOwnerEmail(email, readOwnerEmail(env));
}

function listHostCapabilities(env) {
  const caps = [];
  if (env.AINHO_R2) {
    caps.push("ainho-r2");
  }
  return caps;
}

function formatAppSummary(env, row) {
  const policy = resolveMountPolicy(env, row.mount);
  return {
    activeVersion: row.active_version,
    author: row.author,
    capability: policy.capability,
    mount: row.mount,
    note: row.note,
    updatedAt: row.updated_at,
    visibility: policy.visibility,
  };
}

export {
  checkOidcPublishAccess,
  checkPublishAccess,
  checkRequestedCapability,
  checkViewerAccess,
  formatAppSummary,
  isHostCapabilityAvailable,
  listHostCapabilities,
  readOwnerEmail,
  resolveMountPolicy,
};
