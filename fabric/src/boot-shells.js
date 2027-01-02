const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_NOT_FOUND = 404;
const BOARD_PREFIX = "/board";
const PROJECTIONS_PREFIX = "/projections";
const UI_KIT_PREFIX = "/ui-kit";
const BYPASS_PREFIXES = ["/_", "/api/", "/v1/", "/assets/", "/invite/"];

const PROJECTIONS_BACK_LINK_SCRIPT =
  '<script>(function(){if(window.self!==window.top){return;}function mount(){var a=document.createElement("a");a.href="/";a.textContent="\u2190 Waiter Board";a.setAttribute("data-testid","back-to-board");a.style.cssText="position:fixed;bottom:14px;left:14px;z-index:9999;padding:7px 13px;border-radius:999px;background:#111827;color:#fff;font:600 12px/1 system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 10px rgba(0,0,0,.22)";document.body.appendChild(a);}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",mount);}else{mount();}})();</script>';

function isHtmlAccept(request) {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function withLinkHeader(res, linkValue) {
  const headers = new Headers(res.headers);
  headers.set("link", linkValue);
  return new Response(res.body, { headers, status: res.status });
}

function injectBackLink(html) {
  if (html.includes("</body>")) {
    return html.replace("</body>", `${PROJECTIONS_BACK_LINK_SCRIPT}</body>`);
  }
  return `${html}${PROJECTIONS_BACK_LINK_SCRIPT}`;
}

async function serveRewrittenShell(opts) {
  const res = await opts.env.ASSETS.fetch(new Request(new URL(opts.assetPath, opts.url), opts.request));
  if (res.status !== HTTP_OK) {
    return withLinkHeader(res, opts.linkValue);
  }
  const html = opts.transform(await res.text());
  const headers = new Headers(res.headers);
  headers.set("link", opts.linkValue);
  headers.delete("content-length");
  return new Response(html, { headers, status: res.status });
}

async function serveProjectionsShell(request, env, url) {
  return serveRewrittenShell({
    assetPath: "/projections/projections.html",
    env,
    linkValue: '</projections/_fabric>; rel="fabric"',
    request,
    transform: (raw) => injectBackLink(raw.replaceAll('"/assets/', '"/projections/assets/')),
    url,
  });
}

async function serveUiKitShell(request, env, url) {
  return serveRewrittenShell({
    assetPath: "/ui-kit/index.html",
    env,
    linkValue: '</ui-kit/_fabric>; rel="fabric"',
    request,
    transform: (raw) => raw.replaceAll('"./assets/', '"/ui-kit/assets/').replaceAll('"/assets/', '"/ui-kit/assets/'),
    url,
  });
}

async function serveRootAsset(request, env, url) {
  const boardAsset = await env.ASSETS.fetch(new Request(new URL(`/board${url.pathname}`, url), request));
  if (boardAsset.status !== HTTP_NOT_FOUND) {
    return boardAsset;
  }
  return env.ASSETS.fetch(new Request(new URL(`/projections${url.pathname}`, url), request));
}

async function serveFallbackMountedAsset(request, env, url) {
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

function isExactMountShell(pathname, prefix) {
  return pathname === prefix || pathname === `${prefix}/`;
}

function isShellBypassPath(pathname) {
  return BYPASS_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isEmbedDocument(request, url) {
  return url.searchParams.get("embed") === "1" || request.headers.get("sec-fetch-dest") === "iframe";
}

function shouldWrapInFabricShell(request, url) {
  if (isEmbedDocument(request, url)) {
    return false;
  }
  if (url.pathname === "/") {
    return true;
  }
  return !isShellBypassPath(url.pathname) && request.headers.get("sec-fetch-dest") === "document";
}

async function serveAssetWithLink(opts) {
  const res = await opts.env.ASSETS.fetch(new Request(new URL(opts.assetPath, opts.url), opts.request));
  return withLinkHeader(res, '</_fabric>; rel="fabric"');
}

async function tryHostHtmlShell(request, env, url) {
  if (!isHtmlAccept(request)) {
    return null;
  }
  if (shouldWrapInFabricShell(request, url)) {
    return serveAssetWithLink({ assetPath: "/board/fabric-shell.html", env, request, url });
  }
  if (isExactMountShell(url.pathname, BOARD_PREFIX)) {
    return serveAssetWithLink({ assetPath: "/board/index.html", env, request, url });
  }
  return null;
}

async function tryHostStaticOrShell(request, env, url) {
  if (request.method !== "GET") {
    return null;
  }
  if (url.pathname === "/favicon.ico") {
    return new Response(null, { status: HTTP_NO_CONTENT });
  }
  if (url.pathname.startsWith("/assets/")) {
    return serveRootAsset(request, env, url);
  }
  return tryHostHtmlShell(request, env, url);
}

async function tryFallbackHtmlShell(request, env, url) {
  if (!isHtmlAccept(request)) {
    return null;
  }
  if (isExactMountShell(url.pathname, PROJECTIONS_PREFIX)) {
    return serveProjectionsShell(request, env, url);
  }
  if (isExactMountShell(url.pathname, UI_KIT_PREFIX)) {
    return serveUiKitShell(request, env, url);
  }
  return null;
}

async function tryLegacyMountedFallback(request, env, url) {
  if (request.method !== "GET") {
    return null;
  }
  const assetRes = await serveFallbackMountedAsset(request, env, url);
  if (assetRes !== null) {
    return assetRes;
  }
  return tryFallbackHtmlShell(request, env, url);
}

export { tryHostStaticOrShell, tryLegacyMountedFallback };
