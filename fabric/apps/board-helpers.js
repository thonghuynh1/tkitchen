const ZERO = 0;
const ONE = 1;
const ID_SLICE = 12;
const VALID_COLUMNS = new Set(["todo", "doing", "done"]);
const WAITER_MENTION = /(?:^|\s)@waiter\b/iu;

function checkAuth(request, env) {
  if (env.LOCAL_DEV === "true" && request.headers.get("x-probe-enforce-auth") !== "1") {
    return { ok: true, user: { id: "github:1", isOwner: true, login: "local-owner" } };
  }
  if (!request.headers.get("cf-access-jwt-assertion")) {
    return { ok: false };
  }
  return { ok: true, user: { id: "github:1", isOwner: true, login: "access-user" } };
}

function respondFabric(ctx) {
  const info = {
    app: `${ctx.url.protocol}//${ctx.url.host}/`,
    cards: "/v1/cards",
    edition: ctx.edition,
    help: `tkitchen Waiter Board (${ctx.edition}) running dynamically in a Fabric SQLite DO Facet.`,
    mount: ctx.env.APP_MOUNT,
    protocol: "https://fabric.stevekrouse.com/protocol",
    subApps: ["/projections"],
    version: ctx.env.APP_VERSION,
  };
  if ((ctx.request.headers.get("accept") ?? "").includes("application/json")) {
    return Response.json(info);
  }
  return new Response(info.help, { headers: { "content-type": "text/plain; charset=utf-8" } });
}

function wireChatRow(row) {
  let waiter = null;
  if (row.waiter_status) {
    waiter = { rev: row.waiter_rev, status: row.waiter_status };
  }
  return {
    authorId: row.author_id,
    authorLogin: row.author_login,
    cardId: row.card_id,
    createdAt: row.created_at,
    id: row.id,
    mentionsWaiter: Boolean(row.mentions_waiter),
    parentId: row.parent_id,
    seq: row.seq,
    text: row.text,
    waiter,
  };
}

function readField(obj, key) {
  if (typeof obj === "object" && obj !== null) {
    return obj[key];
  }
  return null;
}

function cleanText(raw) {
  if (typeof raw === "string") {
    return raw.trim();
  }
  return "";
}

function resolveColumn(raw) {
  if (VALID_COLUMNS.has(raw)) {
    return raw;
  }
  return "todo";
}

function randomShortId(prefix) {
  return `${prefix}-${crypto.randomUUID().replaceAll("-", "").slice(ZERO, ID_SLICE)}`;
}

function readGroupKey(pattern, pathname) {
  const matched = pattern.exec(pathname);
  if (matched === null || !matched.groups) {
    return null;
  }
  return decodeURIComponent(matched.groups.cardKey);
}

function waiterFlagsFor(text) {
  if (WAITER_MENTION.test(text)) {
    return { flag: ONE, status: "received" };
  }
  return { flag: ZERO, status: null };
}

function routeSessionPath(pathname, user) {
  if (pathname === "/v1/me") {
    return Response.json({ authenticated: true, ok: true, user });
  }
  if (pathname === "/v1/stream") {
    return new Response("retry: 30000\n: connected\n\n", {
      headers: { "cache-control": "no-cache", "content-type": "text/event-stream; charset=utf-8" },
    });
  }
  return null;
}

export {
  VALID_COLUMNS,
  checkAuth,
  cleanText,
  randomShortId,
  readField,
  readGroupKey,
  resolveColumn,
  respondFabric,
  routeSessionPath,
  waiterFlagsFor,
  wireChatRow,
};
