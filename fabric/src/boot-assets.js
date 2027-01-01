const HTTP_OK = 200;
const ZERO = 0;
const ONE = 1;
const CONTENT_TYPES = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  svg: "image/svg+xml",
};
const BACK_LINK_SCRIPT =
  '<script>(function(){if(window.self!==window.top){return;}function mount(){var a=document.createElement("a");a.href="/";a.textContent="\u2190 Waiter Board";a.setAttribute("data-testid","back-to-board");a.style.cssText="position:fixed;bottom:14px;left:14px;z-index:9999;padding:7px 13px;border-radius:999px;background:#111827;color:#fff;font:600 12px/1 system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 10px rgba(0,0,0,.22)";document.body.appendChild(a);}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",mount);}else{mount();}})();</script>';

function isObject(value) {
  return typeof value === "object" && value !== null;
}

function resolveContentType(assetPath) {
  const last = assetPath.split(".").at(-ONE);
  let ext = "";
  if (typeof last === "string") {
    ext = last.toLowerCase();
  }
  if (ext in CONTENT_TYPES) {
    return CONTENT_TYPES[ext];
  }
  return "application/octet-stream";
}

function normalizeAssetPath(rawPath) {
  if (typeof rawPath !== "string") {
    return null;
  }
  const clean = rawPath.replaceAll("\\", "/").replaceAll(/^\/+/gu, "");
  if (clean === "" || clean.includes("..")) {
    return null;
  }
  return clean;
}

function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary);
}

function decodeBase64Bytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let idx = ZERO; idx < binary.length; idx += ONE) {
    bytes[idx] = binary.codePointAt(idx) ?? ZERO;
  }
  return bytes;
}

function readEntryContentType(rawValue, cleanPath) {
  if (typeof rawValue.contentType === "string") {
    return rawValue.contentType;
  }
  return resolveContentType(cleanPath);
}

function normalizeAssetEntry(cleanPath, rawValue) {
  if (typeof rawValue === "string") {
    return {
      bodyB64: encodeUtf8Base64(rawValue),
      contentType: resolveContentType(cleanPath),
      path: cleanPath,
    };
  }
  if (!isObject(rawValue) || typeof rawValue.bodyBase64 !== "string") {
    return null;
  }
  return { bodyB64: rawValue.bodyBase64, contentType: readEntryContentType(rawValue, cleanPath), path: cleanPath };
}

function parsePublishAssets(rawAssets) {
  if (!isObject(rawAssets)) {
    return [];
  }
  const list = [];
  for (const [rawPath, rawValue] of Object.entries(rawAssets)) {
    const cleanPath = normalizeAssetPath(rawPath);
    if (cleanPath !== null) {
      const entry = normalizeAssetEntry(cleanPath, rawValue);
      if (entry !== null) {
        list.push(entry);
      }
    }
  }
  return list;
}

function injectBackLink(html) {
  if (html.includes("</body>")) {
    return html.replace("</body>", `${BACK_LINK_SCRIPT}</body>`);
  }
  return `${html}${BACK_LINK_SCRIPT}`;
}

function rewriteMountedHtml(rawHtml, mount) {
  if (mount === "/") {
    return rawHtml;
  }
  const rewritten = rawHtml.replaceAll('"./assets/', `"${mount}/assets/`).replaceAll('"/assets/', `"${mount}/assets/`);
  return injectBackLink(rewritten);
}

function isSpaSubPath(subPath) {
  return !subPath.startsWith("/api/") && !subPath.startsWith("/assets/") && !subPath.startsWith("/_");
}

function formatFabricLink(mount) {
  if (mount === "/") {
    return '</_fabric>; rel="fabric"';
  }
  return `<${mount}/_fabric>; rel="fabric"`;
}

function buildAssetResponse(row, mount) {
  const bytes = decodeBase64Bytes(row.body_b64);
  const headers = new Headers({ "content-type": row.content_type });
  if (row.path.startsWith("assets/")) {
    headers.set("cache-control", "public, max-age=31536000, immutable");
  }
  headers.set("link", formatFabricLink(mount));
  return new Response(bytes, { headers, status: HTTP_OK });
}

function buildSpaHtmlResponse(row, mount) {
  const rawHtml = new TextDecoder().decode(decodeBase64Bytes(row.body_b64));
  const html = rewriteMountedHtml(rawHtml, mount);
  const headers = new Headers({
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
    link: formatFabricLink(mount),
  });
  return new Response(html, { headers, status: HTTP_OK });
}

function isHtmlRequest(request) {
  return request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
}

function parseVersionMeta(raw) {
  if (typeof raw !== "string" || raw === "") {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function findVersionAsset(sql, versionId, assetPath) {
  const rows = sql
    .exec(
      "SELECT path, content_type, body_b64 FROM version_assets WHERE version_id = ? AND path = ?",
      versionId,
      assetPath,
    )
    .toArray();
  if (rows.length > ZERO) {
    return rows[ZERO];
  }
  return null;
}

function tryServeSpaFallback(args) {
  const meta = parseVersionMeta(args.active.meta_json);
  if (meta.spaFallback !== true || !isHtmlRequest(args.request) || !isSpaSubPath(args.subPath)) {
    return null;
  }
  const indexRow = findVersionAsset(args.sql, args.active.id, "index.html");
  if (indexRow === null) {
    return null;
  }
  return buildSpaHtmlResponse(indexRow, args.active.mount);
}

function tryServePublishedAsset(args) {
  if (args.request.method !== "GET") {
    return null;
  }
  const relPath = args.subPath.replaceAll(/^\/+/gu, "");
  if (relPath !== "") {
    const exact = findVersionAsset(args.sql, args.active.id, relPath);
    if (exact !== null) {
      return buildAssetResponse(exact, args.active.mount);
    }
  }
  return tryServeSpaFallback(args);
}

function storeVersionAssets(sql, versionId, assets) {
  for (const asset of assets) {
    sql.exec(
      "INSERT OR REPLACE INTO version_assets (version_id, path, content_type, body_b64) VALUES (?, ?, ?, ?)",
      versionId,
      asset.path,
      asset.contentType,
      asset.bodyB64,
    );
  }
}

function ensureBootSchema(sql) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS apps (mount TEXT PRIMARY KEY, active_version INTEGER NOT NULL, updated_at TEXT NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, mount TEXT NOT NULL, files_json TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS version_assets (version_id INTEGER NOT NULL, path TEXT NOT NULL, content_type TEXT NOT NULL, body_b64 TEXT NOT NULL, PRIMARY KEY (version_id, path))",
  );
  const cols = sql.exec("PRAGMA table_info(versions)").toArray();
  if (!cols.some((col) => col.name === "meta_json")) {
    sql.exec("ALTER TABLE versions ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'");
  }
}

function insertVersionWithAssets(args) {
  const assets = parsePublishAssets(args.assets);
  const meta = { assetCount: assets.length, spaFallback: args.spaFallback === true };
  const [inserted] = args.sql
    .exec(
      "INSERT INTO versions (mount, files_json, meta_json, note, author, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      args.mount,
      JSON.stringify(args.files),
      JSON.stringify(meta),
      args.note,
      args.author,
      args.now,
    )
    .toArray();
  storeVersionAssets(args.sql, inserted.id, assets);
  args.sql.exec(
    "INSERT INTO apps (mount, active_version, updated_at) VALUES (?, ?, ?) ON CONFLICT(mount) DO UPDATE SET active_version = excluded.active_version, updated_at = excluded.updated_at",
    args.mount,
    inserted.id,
    args.now,
  );
  return inserted.id;
}

function selectActiveVersion(sql, mount) {
  const rows = sql
    .exec(
      "SELECT v.id, v.mount, v.files_json, v.meta_json, v.note, v.author, v.created_at FROM apps a JOIN versions v ON v.id = a.active_version WHERE a.mount = ?",
      mount,
    )
    .toArray();
  if (rows.length > ZERO) {
    return rows[ZERO];
  }
  return null;
}

function selectVersionByTag(sql, mount, versionTag) {
  if (versionTag === "live") {
    return selectActiveVersion(sql, mount);
  }
  const rows = sql
    .exec(
      "SELECT id, mount, files_json, note, author, created_at FROM versions WHERE mount = ? AND id = ?",
      mount,
      Number(versionTag),
    )
    .toArray();
  return rows[ZERO] ?? null;
}

export { ensureBootSchema, insertVersionWithAssets, selectActiveVersion, selectVersionByTag, tryServePublishedAsset };
