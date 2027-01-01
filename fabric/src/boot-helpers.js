import { checkOidcPublishAccess, checkPublishAccess } from "./boot-policy.js";
import { normalizeMount, stripMount } from "./boot-gates.js";

const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const PROJECTIONS_PREFIX = "/projections";
const UI_KIT_PREFIX = "/ui-kit";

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

function isHtmlAccept(request) {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function isProjectionsApiPath(pathname) {
  return pathname === "/api/events" || pathname === "/api/plans" || pathname.startsWith("/api/plans/");
}

function withLinkHeader(res, linkValue) {
  const headers = new Headers(res.headers);
  headers.set("link", linkValue);
  return new Response(res.body, { headers, status: res.status });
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

const PROJECTIONS_BACK_LINK_SCRIPT =
  '<script>(function(){if(window.self!==window.top){return;}function mount(){var a=document.createElement("a");a.href="/";a.textContent="\u2190 Waiter Board";a.setAttribute("data-testid","back-to-board");a.style.cssText="position:fixed;bottom:14px;left:14px;z-index:9999;padding:7px 13px;border-radius:999px;background:#111827;color:#fff;font:600 12px/1 system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 10px rgba(0,0,0,.22)";document.body.appendChild(a);}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",mount);}else{mount();}})();</script>';

function injectBackLink(html) {
  if (html.includes("</body>")) {
    return html.replace("</body>", `${PROJECTIONS_BACK_LINK_SCRIPT}</body>`);
  }
  return `${html}${PROJECTIONS_BACK_LINK_SCRIPT}`;
}

async function serveProjectionsShell(request, env, url) {
  const res = await env.ASSETS.fetch(new Request(new URL("/projections/projections.html", url), request));
  const linkValue = '</projections/_fabric>; rel="fabric"';
  if (res.status !== HTTP_OK) {
    return withLinkHeader(res, linkValue);
  }
  const rawHtml = await res.text();
  const html = injectBackLink(rawHtml.replaceAll('"/assets/', '"/projections/assets/'));
  const headers = new Headers(res.headers);
  headers.set("link", linkValue);
  headers.delete("content-length");
  return new Response(html, { headers, status: res.status });
}

async function serveUiKitShell(request, env, url) {
  const res = await env.ASSETS.fetch(new Request(new URL("/ui-kit/index.html", url), request));
  const linkValue = '</ui-kit/_fabric>; rel="fabric"';
  if (res.status !== HTTP_OK) {
    return withLinkHeader(res, linkValue);
  }
  const rawHtml = await res.text();
  const html = injectBackLink(
    rawHtml.replaceAll('"./assets/', '"/ui-kit/assets/').replaceAll('"/assets/', '"/ui-kit/assets/'),
  );
  const headers = new Headers(res.headers);
  headers.set("link", linkValue);
  headers.delete("content-length");
  return new Response(html, { headers, status: res.status });
}

async function serveRootAsset(request, env, url) {
  const boardAsset = await env.ASSETS.fetch(new Request(new URL(`/board${url.pathname}`, url), request));
  if (boardAsset.status !== HTTP_NOT_FOUND) {
    return boardAsset;
  }
  return env.ASSETS.fetch(new Request(new URL(`/projections${url.pathname}`, url), request));
}

async function serveMountedAsset(request, env, url) {
  if (url.pathname.startsWith("/projections/assets/")) {
    const rel = url.pathname.slice(PROJECTIONS_PREFIX.length);
    return env.ASSETS.fetch(new Request(new URL(`/projections${rel}`, url), request));
  }
  if (url.pathname.startsWith("/ui-kit/assets/")) {
    const rel = url.pathname.slice(UI_KIT_PREFIX.length);
    return env.ASSETS.fetch(new Request(new URL(`/ui-kit${rel}`, url), request));
  }
  return null;
}

async function serveStaticAssets(request, env, url) {
  if (request.method !== "GET") {
    return null;
  }
  if (url.pathname === "/favicon.ico") {
    return new Response(null, { status: HTTP_NO_CONTENT });
  }
  if (url.pathname.startsWith("/assets/")) {
    return serveRootAsset(request, env, url);
  }
  return serveMountedAsset(request, env, url);
}

function isExactMountShell(pathname, prefix) {
  return pathname === prefix || pathname === `${prefix}/`;
}

async function serveMountedShell(request, env, url) {
  if (isExactMountShell(url.pathname, PROJECTIONS_PREFIX)) {
    return serveProjectionsShell(request, env, url);
  }
  if (isExactMountShell(url.pathname, UI_KIT_PREFIX)) {
    return serveUiKitShell(request, env, url);
  }
  return null;
}

async function serveHtmlShells(request, env, url) {
  if (request.method !== "GET" || !isHtmlAccept(request)) {
    return null;
  }
  if (url.pathname === "/") {
    const res = await env.ASSETS.fetch(new Request(new URL("/board/index.html", url), request));
    return withLinkHeader(res, '</_fabric>; rel="fabric"');
  }
  return serveMountedShell(request, env, url);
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

async function tryStaticOrShell(request, env, url) {
  const assetRes = await serveStaticAssets(request, env, url);
  if (assetRes !== null) {
    return assetRes;
  }
  return serveHtmlShells(request, env, url);
}

function dispatchToBoot(boot, request, url) {
  if (isProjectionsApiPath(url.pathname)) {
    const rewritten = new URL(url.toString());
    rewritten.pathname = `${PROJECTIONS_PREFIX}${url.pathname}`;
    return boot.fetch(buildInnerRequest(rewritten, request, request.headers));
  }
  return boot.fetch(request);
}

async function routeEdgeRequest(request, env) {
  const url = new URL(request.url);
  const boot = env.BOOT.getByName("main-world");
  const kernelRes = await tryHandleKernel({ boot, env, request, url });
  if (kernelRes !== null) {
    return kernelRes;
  }
  const staticRes = await tryStaticOrShell(request, env, url);
  if (staticRes !== null) {
    return staticRes;
  }
  return dispatchToBoot(boot, request, url);
}

export { forwardToFacet, isMountMatch, routeEdgeRequest };
