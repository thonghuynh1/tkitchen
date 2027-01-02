import { WorkerEntrypoint } from "cloudflare:workers";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const TWO = 2;
const ALLOWED_READ_KEYS =
  /^(?:web\/sessions-index\.json|web\/pulse-snapshot\.json|web\/workers-snapshot\.json|web\/sessions\/[a-zA-Z0-9_-]+\.json|reflex-state\.json|workers-state\.json)$/u;
const ALLOWED_PROD_WRITE_KEYS = /^(?:reflex-state|workers-state)\.json$/u;

function scopedKey(env, relKey) {
  let raw = "";
  if (typeof env.AINHO_R2_PREFIX === "string") {
    raw = env.AINHO_R2_PREFIX.trim();
  }
  const cleanPrefix = raw.replaceAll(/^\/+|\/+$/gu, "");
  const cleanRel = relKey.replaceAll(/^\/+/gu, "");
  if (cleanPrefix === "") {
    return `v2/${cleanRel}`;
  }
  return `${cleanPrefix}/v2/${cleanRel}`;
}

function canWriteKey(env, relKey) {
  if (ALLOWED_PROD_WRITE_KEYS.test(relKey)) {
    return true;
  }
  return env.LOCAL_DEV === "true" && ALLOWED_READ_KEYS.test(relKey);
}

async function readScopedJson(env, relKey) {
  const obj = await env.AINHO_R2.get(scopedKey(env, relKey));
  if (obj === null) {
    return { data: null, etag: null };
  }
  try {
    return { data: JSON.parse(await obj.text()), etag: obj.etag ?? null };
  } catch {
    return { data: null, etag: obj.etag ?? null };
  }
}

async function writeScopedCas(env, body) {
  const { etag = null, key: relKey, payload } = body;
  if (typeof relKey !== "string" || !canWriteKey(env, relKey)) {
    return Response.json({ ok: false }, { status: HTTP_FORBIDDEN });
  }
  let onlyIf = { etagDoesNotMatch: "*" };
  if (typeof etag === "string") {
    onlyIf = { etagMatches: etag };
  }
  const encoded = `${JSON.stringify(payload, null, TWO)}\n`;
  const res = await env.AINHO_R2.put(scopedKey(env, relKey), encoded, {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
    onlyIf,
  });
  return Response.json({ ok: res !== null }, { status: HTTP_OK });
}

async function writeDevSeed(env, body) {
  const { key: relKey, payload } = body;
  if (env.LOCAL_DEV !== "true" || typeof relKey !== "string" || !ALLOWED_READ_KEYS.test(relKey)) {
    return Response.json({ ok: false }, { status: HTTP_FORBIDDEN });
  }
  const fullKey = scopedKey(env, relKey);
  await env.AINHO_R2.put(fullKey, JSON.stringify(payload ?? {}), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  return Response.json({ key: fullKey, ok: true }, { status: HTTP_OK });
}

async function handleGet(env, url) {
  const relKey = url.searchParams.get("key") ?? "";
  if (!ALLOWED_READ_KEYS.test(relKey)) {
    return Response.json({ data: null, etag: null }, { status: HTTP_FORBIDDEN });
  }
  return Response.json(await readScopedJson(env, relKey), { status: HTTP_OK });
}

async function handlePost(env, url, request) {
  const body = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) {
    return Response.json({ ok: false }, { status: HTTP_BAD_REQUEST });
  }
  if (url.pathname === "/cas") {
    return writeScopedCas(env, body);
  }
  if (url.pathname === "/seed") {
    return writeDevSeed(env, body);
  }
  return Response.json({ ok: false }, { status: HTTP_NOT_FOUND });
}

async function dispatchGateway(env, url, request) {
  if (request.method === "GET" && url.pathname === "/get") {
    return handleGet(env, url);
  }
  if (request.method === "POST") {
    return handlePost(env, url, request);
  }
  return Response.json({ ok: false }, { status: HTTP_NOT_FOUND });
}

class MemoryR2Gateway extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname !== "ainho-r2.internal" || !this.env.AINHO_R2) {
      return Response.json({ ok: false }, { status: HTTP_FORBIDDEN });
    }
    return dispatchGateway(this.env, url, request);
  }
}

export { MemoryR2Gateway };
