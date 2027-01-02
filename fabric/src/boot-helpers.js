import { checkOidcPublishAccess, checkPublishAccess } from "./boot-policy.js";
import { normalizeMount, stripMount } from "./boot-gates.js";
import { tryHostStaticOrShell, tryLegacyMountedFallback } from "./boot-shells.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const PROJECTIONS_PREFIX = "/projections";
const MEMORY_PREFIX = "/memory";
const MEMORY_API_PREFIX = "/memory/api/";
const MEMORY_DEV_API_PREFIX = "/memory/api/dev/";

function fabricLinkHeader(mount) {
  if (mount === "/") {
    return '</_fabric>; rel="fabric"';
  }
  return `<${mount}/_fabric>; rel="fabric"`;
}

function isBodylessMethod(method) {
  return method === "GET" || method === "HEAD";
}

function isMountMatch(mount, pathname) {
  if (mount === "/") {
    return true;
  }
  return pathname === mount || pathname.startsWith(`${mount}/`);
}

function isProjectionsApiPath(pathname) {
  return pathname === "/api/events" || pathname === "/api/plans" || pathname.startsWith("/api/plans/");
}

function statusFromOutcome(outcome) {
  if (outcome.ok) {
    return HTTP_OK;
  }
  if (typeof outcome.status === "number") {
    return outcome.status;
  }
  return HTTP_BAD_REQUEST;
}

async function handleKernelSource(boot, url) {
  const mount = url.searchParams.get("mount") ?? "/";
  const ver = url.searchParams.get("version") ?? "live";
  const src = await boot.getSource(mount, ver);
  if (src === null) {
    return Response.json({ error: "not found", ok: false }, { status: HTTP_NOT_FOUND });
  }
  return Response.json(src);
}

async function handleKernelApps(boot, pathname) {
  if (pathname === "/_kernel/health") {
    const [apps, capabilities] = await Promise.all([boot.listApps(), boot.listCapabilities()]);
    return Response.json({ apps, capabilities, kernel: "tkitchen-fabric", ok: true });
  }
  if (pathname === "/_kernel/apps") {
    return Response.json({ apps: await boot.listApps(), ok: true });
  }
  return null;
}

async function handleKernelRead(boot, url) {
  const appRes = await handleKernelApps(boot, url.pathname);
  if (appRes !== null) {
    return appRes;
  }
  if (url.pathname === "/_kernel/versions") {
    const outcome = await boot.listVersions(url.searchParams.get("mount") ?? "/");
    return Response.json(outcome, { status: statusFromOutcome(outcome) });
  }
  if (url.pathname === "/_kernel/source") {
    return handleKernelSource(boot, url);
  }
  return null;
}

async function dispatchKernelWrite(boot, pathname, body) {
  if (pathname === "/_kernel/publish") {
    return boot.publish(body);
  }
  return boot.rollback(body);
}

async function handleOidcPublish(ctx) {
  const body = (await ctx.request.json().catch(() => null)) ?? {};
  const mount = normalizeMount(body.mount);
  if (mount === null) {
    return Response.json({ error: "invalid mount", ok: false }, { status: HTTP_BAD_REQUEST });
  }
  const auth = await checkOidcPublishAccess({ env: ctx.env, mount, request: ctx.request });
  if (!auth.ok) {
    return Response.json({ error: auth.error, ok: false }, { status: auth.status });
  }
  const outcome = await ctx.boot.publish({ ...body, author: auth.author });
  return Response.json(outcome, { status: statusFromOutcome(outcome) });
}

async function handleOwnerKernelWrite(ctx) {
  const { boot, env, request, url } = ctx;
  const auth = await checkPublishAccess(request, env);
  if (!auth.ok) {
    return Response.json({ error: auth.error, ok: false }, { status: auth.status });
  }
  const body = (await request.json().catch(() => null)) ?? {};
  const outcome = await dispatchKernelWrite(boot, url.pathname, body);
  return Response.json(outcome, { status: statusFromOutcome(outcome) });
}

async function handleKernelWrite(ctx) {
  if (ctx.url.pathname === "/_kernel/oidc/publish") {
    return handleOidcPublish(ctx);
  }
  if (ctx.url.pathname === "/_kernel/publish" || ctx.url.pathname === "/_kernel/rollback") {
    return handleOwnerKernelWrite(ctx);
  }
  return null;
}

async function tryHandleKernel(ctx) {
  if (ctx.request.method === "GET") {
    return handleKernelRead(ctx.boot, ctx.url);
  }
  if (ctx.request.method === "POST") {
    return handleKernelWrite(ctx);
  }
  return null;
}

function buildInnerRequest(url, request, headers) {
  if (isBodylessMethod(request.method)) {
    return new Request(url.toString(), { headers, method: request.method });
  }
  return new Request(url.toString(), { body: request.body, headers, method: request.method });
}

async function forwardToFacet(args) {
  const headers = new Headers(args.request.headers);
  headers.set("x-fabric-mount", args.mount);
  headers.set("x-fabric-version", String(args.versionNumber));
  const innerReq = buildInnerRequest(stripMount(args.url, args.mount), args.request, headers);
  const res = await args.facet.fetch(innerReq);
  const outHeaders = new Headers(res.headers);
  outHeaders.set("x-fabric-mount", args.mount);
  outHeaders.set("x-fabric-version", String(args.versionNumber));
  outHeaders.set("link", fabricLinkHeader(args.mount));
  return new Response(res.body, { headers: outHeaders, status: res.status });
}

function dispatchToBoot(boot, request, url) {
  if (isProjectionsApiPath(url.pathname)) {
    const rewritten = new URL(url.toString());
    rewritten.pathname = `${PROJECTIONS_PREFIX}${url.pathname}`;
    return boot.fetch(buildInnerRequest(rewritten, request, request.headers));
  }
  return boot.fetch(request);
}

async function dispatchWithFallback(ctx) {
  const bootRes = await dispatchToBoot(ctx.boot, ctx.request, ctx.url);
  if (bootRes.status !== HTTP_NOT_FOUND) {
    return bootRes;
  }
  const fallbackRes = await tryLegacyMountedFallback(ctx.request, ctx.env, ctx.url);
  return fallbackRes ?? bootRes;
}

function readLocalMemoryOrigin(env) {
  if (env.LOCAL_DEV !== "true" || typeof env.AINHO_LOCAL_API !== "string") {
    return null;
  }
  const trimmed = env.AINHO_LOCAL_API.trim().replaceAll(/\/+$/gu, "");
  if (trimmed === "") {
    return null;
  }
  return trimmed;
}

function shouldProxyLocalMemoryApi(request, url) {
  if (request.headers.get("x-probe-enforce-auth") === "1") {
    return false;
  }
  if (!url.pathname.startsWith(MEMORY_API_PREFIX)) {
    return false;
  }
  return !url.pathname.startsWith(MEMORY_DEV_API_PREFIX);
}

async function fetchLocalMemoryProxy(origin, request, url) {
  const apiPath = url.pathname.slice(MEMORY_PREFIX.length);
  const apiUrl = `${origin}${apiPath}${url.search}`;
  const headers = new Headers(request.headers);
  headers.delete("host");
  const proxied = await fetch(buildInnerRequest(apiUrl, request, headers));
  const outHeaders = new Headers(proxied.headers);
  outHeaders.set("x-fabric-mount", MEMORY_PREFIX);
  outHeaders.set("x-fabric-source", "local-live");
  outHeaders.set("link", fabricLinkHeader(MEMORY_PREFIX));
  return new Response(proxied.body, { headers: outHeaders, status: proxied.status });
}

async function tryProxyLocalMemoryApi(request, env, url) {
  const origin = readLocalMemoryOrigin(env);
  if (origin === null || !shouldProxyLocalMemoryApi(request, url)) {
    return null;
  }
  try {
    return await fetchLocalMemoryProxy(origin, request, url);
  } catch {
    return null;
  }
}

async function dispatchEdgeFallback(ctx) {
  const hostRes = await tryHostStaticOrShell(ctx.request, ctx.env, ctx.url);
  if (hostRes !== null) {
    return hostRes;
  }
  const localMemoryRes = await tryProxyLocalMemoryApi(ctx.request, ctx.env, ctx.url);
  if (localMemoryRes !== null) {
    return localMemoryRes;
  }
  return dispatchWithFallback(ctx);
}

async function routeEdgeRequest(request, env) {
  const url = new URL(request.url);
  const boot = env.BOOT.getByName("main-world");
  const kernelRes = await tryHandleKernel({ boot, env, request, url });
  if (kernelRes !== null) {
    return kernelRes;
  }
  return dispatchEdgeFallback({ boot, env, request, url });
}

export { forwardToFacet, isMountMatch, routeEdgeRequest };
