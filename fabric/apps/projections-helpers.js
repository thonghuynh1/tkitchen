const ZERO = 0;
const ONE = 1;

function readObj(obj, key) {
  if (typeof obj === "object" && obj !== null) {
    return obj[key];
  }
  return null;
}

function readStr(obj, key, fallback) {
  const val = readObj(obj, key);
  if (typeof val === "string" && val !== "") {
    return val;
  }
  return fallback;
}

function checkAuth(request, env) {
  if (env.LOCAL_DEV === "true" && request.headers.get("x-probe-enforce-auth") !== "1") {
    return true;
  }
  return Boolean(request.headers.get("cf-access-jwt-assertion"));
}

function decisionStatusFor(item, resolved) {
  const resolvedStatus = readStr(readObj(resolved, item.id), "status", "");
  if (resolvedStatus !== "") {
    return resolvedStatus;
  }
  return readStr(item, "status", "open");
}

function countOpenDecisions(spec, decisions) {
  const resolved = readObj(decisions, "resolved") ?? {};
  const rawList = readObj(spec, "decisions");
  const list = [];
  if (Array.isArray(rawList)) {
    list.push(...rawList);
  }
  let open = ZERO;
  for (const item of list) {
    if (decisionStatusFor(item, resolved) === "open") {
      open += ONE;
    }
  }
  return { open, total: list.length };
}

function readProofOk(coverage) {
  if (coverage === null) {
    return null;
  }
  const okVal = readObj(readObj(coverage, "summary"), "ok");
  if (typeof okVal === "boolean") {
    return okVal;
  }
  return true;
}

function readRepos(meta) {
  const raw = readObj(meta, "repos");
  if (Array.isArray(raw)) {
    return raw;
  }
  return [];
}

function summarizePlan(bundle) {
  const meta = readObj(bundle.spec, "meta");
  const counts = countOpenDecisions(bundle.spec, bundle.decisions);
  const updatedAt = readStr(bundle.decisions, "updatedAt", readStr(meta, "updatedAt", new Date().toISOString()));
  return {
    baseRef: readStr(meta, "baseRef", "main"),
    feature: readStr(meta, "feature", bundle.slug),
    id: readStr(meta, "id", bundle.slug),
    openDecisions: counts.open,
    proofOk: readProofOk(bundle.coverage),
    publishState: readStr(meta, "publishState", "draft"),
    repos: readRepos(meta),
    title: readStr(meta, "title", bundle.slug),
    totalDecisions: counts.total,
    updatedAt,
  };
}

function defaultDecisions(slug, spec) {
  const meta = readObj(spec, "meta");
  return {
    resolved: {},
    schemaVersion: "0.1",
    specId: readStr(meta, "id", slug),
    updatedAt: readStr(meta, "updatedAt", new Date().toISOString()),
  };
}

function parseOptionalJson(raw) {
  if (typeof raw === "string" && raw !== "") {
    return JSON.parse(raw);
  }
  return null;
}

function stringifyOptional(val) {
  if (val !== null) {
    return JSON.stringify(val);
  }
  return null;
}

function respondFabric(ctx) {
  const info = {
    app: `${ctx.url.protocol}//${ctx.url.host}/projections/`,
    edition: ctx.edition,
    help: `code-viewer Projections (${ctx.edition}) running dynamically in a Fabric SQLite DO Facet.`,
    mount: ctx.env.APP_MOUNT,
    plansIndex: "/projections/api/plans/index",
    protocol: "https://fabric.stevekrouse.com/protocol",
    version: ctx.env.APP_VERSION,
  };
  if ((ctx.request.headers.get("accept") ?? "").includes("application/json")) {
    return Response.json(info);
  }
  return new Response(info.help, { headers: { "content-type": "text/plain; charset=utf-8" } });
}

function readSlugGroup(pattern, pathname) {
  const matched = pattern.exec(pathname);
  if (matched === null || !matched.groups) {
    return null;
  }
  return decodeURIComponent(matched.groups.slug);
}

function isValidSpecShape(spec) {
  const meta = readObj(spec, "meta");
  const behavior = readObj(spec, "behavior");
  if (meta === null || behavior === null) {
    return false;
  }
  return readStr(meta, "schemaVersion", "") === "0.1" && Array.isArray(readObj(meta, "targets"));
}

export {
  checkAuth,
  defaultDecisions,
  isValidSpecShape,
  parseOptionalJson,
  readObj,
  readSlugGroup,
  readStr,
  respondFabric,
  stringifyOptional,
  summarizePlan,
};
