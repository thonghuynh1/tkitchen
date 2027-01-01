import { isHostCapabilityAvailable, readOwnerEmail, resolveMountPolicy } from "./boot-policy.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const ZERO = 0;
const ONE = 1;
const MOUNT_PATTERN = /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/u;

function normalizeMount(raw) {
  if (typeof raw !== "string" || !raw.startsWith("/")) {
    return null;
  }
  if (raw === "/") {
    return "/";
  }
  const trimmed = raw.replace(/\/+$/u, "");
  if (MOUNT_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function facetKey(mount) {
  if (mount === "/") {
    return "app-root";
  }
  return `app-${mount.slice(ONE).replaceAll("/", "~")}`;
}

function normalizedSubPath(rest) {
  if (rest.length === ZERO) {
    return "/";
  }
  if (rest.startsWith("/")) {
    return rest;
  }
  return `/${rest}`;
}

function stripMount(url, mount) {
  const next = new URL(url.toString());
  if (mount !== "/") {
    next.pathname = normalizedSubPath(next.pathname.slice(mount.length));
  }
  return next;
}

function moduleEntry(name, content) {
  if (name.endsWith(".js") || name.endsWith(".mjs")) {
    return { js: String(content) };
  }
  if (name.endsWith(".json")) {
    return { json: JSON.parse(String(content)) };
  }
  return { text: String(content) };
}

function toModules(files) {
  const mods = {};
  for (const [name, content] of Object.entries(files)) {
    mods[name] = moduleEntry(name, content);
  }
  return mods;
}

function errorDetail(error) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function readObjectField(obj, key) {
  if (typeof obj === "object" && obj !== null) {
    return obj[key];
  }
  return null;
}

function safeCleanText(value, fallback) {
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return fallback;
}

function hasIndexJs(files) {
  return typeof files === "object" && files !== null && typeof files["index.js"] === "string";
}

function isWorksBodyOk(body) {
  return typeof body === "object" && body !== null && body.ok === true;
}

async function checkCandidateFacet(checkFacet) {
  const worksRes = await checkFacet.fetch(new Request("https://check.local/_check/works"));
  const worksBody = await worksRes.json().catch(() => null);
  if (worksRes.status !== HTTP_OK || !isWorksBodyOk(worksBody)) {
    return { detail: `expected 200 { ok: true }, got ${String(worksRes.status)}`, gate: "works", ok: false };
  }
  const closedRes = await checkFacet.fetch(
    new Request("https://check.local/_check/closed", { headers: { "x-probe-enforce-auth": "1" } }),
  );
  if (closedRes.status !== HTTP_UNAUTHORIZED) {
    return { detail: `expected 401 without auth, got ${String(closedRes.status)}`, gate: "closed", ok: false };
  }
  return { ok: true };
}

function validatePublishPayload(payload) {
  const mount = normalizeMount(readObjectField(payload, "mount"));
  if (mount === null) {
    return { error: "mount must start with '/' (e.g. '/' or '/projections')", ok: false, status: HTTP_BAD_REQUEST };
  }
  const files = readObjectField(payload, "files");
  if (!hasIndexJs(files)) {
    return { error: "files must include string 'index.js'", ok: false, status: HTTP_BAD_REQUEST };
  }
  return { files, mount, ok: true };
}

function buildFacetConfig(args) {
  const { capability } = resolveMountPolicy(args.hostEnv, args.mount);
  const baseEnv = {
    APP_MOUNT: args.mount,
    APP_VERSION: String(args.cacheTag),
    LOCAL_DEV: args.hostEnv.LOCAL_DEV ?? "false",
  };
  const cfg = {
    compatibilityDate: "2026-12-27",
    env: baseEnv,
    globalOutbound: null,
    mainModule: "index.js",
    modules: toModules(args.files),
  };
  if (capability === "ainho-r2" && isHostCapabilityAvailable(args.hostEnv, capability)) {
    return {
      ...cfg,
      env: { ...baseEnv, AINHO_OWNER_EMAIL: readOwnerEmail(args.hostEnv), AINHO_STORE_ENABLED: "true" },
      globalOutbound: args.hostExports.MemoryR2Gateway,
    };
  }
  return cfg;
}

export {
  buildFacetConfig,
  checkCandidateFacet,
  errorDetail,
  facetKey,
  normalizeMount,
  readObjectField,
  safeCleanText,
  stripMount,
  toModules,
  validatePublishPayload,
};
