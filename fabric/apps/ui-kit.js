import { DurableObject } from "cloudflare:workers";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const ZERO = 0;
const EDITION = "v1-ui-kit";
const MOCKUP_ROUTE = /^\/api\/mockups\/(?<slug>[^/]+)$/u;

function checkAuth(request, env) {
  if (request.headers.get("x-probe-enforce-auth") !== "1" && env.LOCAL_DEV === "true") {
    return true;
  }
  const email = request.headers.get("cf-access-authenticated-user-email");
  return typeof email === "string" && email.length > ZERO;
}

function readSlug(pathname) {
  const matched = MOCKUP_ROUTE.exec(pathname);
  if (matched === null) {
    return null;
  }
  const { groups } = matched;
  if (!groups || typeof groups.slug !== "string") {
    return null;
  }
  return groups.slug;
}

function respondFabric(env, request, url) {
  return Response.json({
    app: "tstack-ui-kit",
    edition: EDITION,
    mount: env.APP_MOUNT ?? "/ui-kit",
    origin: url.origin,
    routes: ["GET /api/mockups", "GET /api/mockups/:slug", "PUT /api/mockups/:slug", "DELETE /api/mockups/:slug"],
    user: request.headers.get("cf-access-authenticated-user-email") ?? "local-dev",
    version: env.APP_VERSION ?? "0",
  });
}

function readAppName(payload) {
  if (typeof payload.app === "string") {
    return payload.app;
  }
  return "prototype";
}

function readMockupStatus(payload) {
  if (payload.status === "ready") {
    return "ready";
  }
  return "draft";
}

class App extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS mockups (slug TEXT PRIMARY KEY, title TEXT NOT NULL, app TEXT NOT NULL, status TEXT NOT NULL, body_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
      );
    });
  }

  #listMockups() {
    const rows = this.ctx.storage.sql
      .exec("SELECT slug, title, app, status, updated_at FROM mockups ORDER BY updated_at DESC")
      .toArray();
    return Response.json({ items: rows });
  }

  #getMockup(slug) {
    const rows = this.ctx.storage.sql
      .exec("SELECT slug, title, app, status, body_json, updated_at FROM mockups WHERE slug = ?", slug)
      .toArray();
    if (rows.length === ZERO) {
      return Response.json({ error: `Unknown mockup '${slug}'`, ok: false }, { status: HTTP_NOT_FOUND });
    }
    const row = rows[ZERO];
    return Response.json({
      app: row.app,
      body: JSON.parse(row.body_json),
      slug: row.slug,
      status: row.status,
      title: row.title,
      updatedAt: row.updated_at,
    });
  }

  async #putMockup(slug, request) {
    const payload = await request.json().catch(() => null);
    if (payload === null || typeof payload !== "object" || typeof payload.title !== "string") {
      return Response.json(
        { error: "valid mockup payload with title required", ok: false },
        { status: HTTP_BAD_REQUEST },
      );
    }
    const now = new Date().toISOString();
    const app = readAppName(payload);
    const status = readMockupStatus(payload);
    this.ctx.storage.sql.exec(
      "INSERT INTO mockups (slug, title, app, status, body_json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET title = excluded.title, app = excluded.app, status = excluded.status, body_json = excluded.body_json, updated_at = excluded.updated_at",
      slug,
      payload.title,
      app,
      status,
      JSON.stringify(payload.body ?? {}),
      now,
    );
    return Response.json({ ok: true, slug, updatedAt: now });
  }

  #deleteMockup(slug) {
    this.ctx.storage.sql.exec("DELETE FROM mockups WHERE slug = ?", slug);
    return Response.json({ deleted: slug, ok: true });
  }

  async #routeMockupSlug(request, slug) {
    if (request.method === "GET") {
      return this.#getMockup(slug);
    }
    if (request.method === "PUT") {
      return this.#putMockup(slug, request);
    }
    if (request.method === "DELETE") {
      return this.#deleteMockup(slug);
    }
    return Response.json({ error: "not found", ok: false }, { status: HTTP_NOT_FOUND });
  }

  async #routeApi(request, pathname) {
    if (!checkAuth(request, this.env)) {
      return Response.json({ error: "unauthorized", ok: false }, { status: HTTP_UNAUTHORIZED });
    }
    if (request.method === "GET" && pathname === "/api/mockups") {
      return this.#listMockups();
    }
    const slug = readSlug(pathname);
    if (slug !== null) {
      return this.#routeMockupSlug(request, slug);
    }
    return Response.json({ error: "not found", ok: false }, { status: HTTP_NOT_FOUND });
  }

  #routeChecks(request, pathname) {
    if (pathname === "/_check/works") {
      const count = this.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM mockups").one().c;
      return Response.json({ app: "tstack-ui-kit", edition: EDITION, mockups: count, ok: true }, { status: HTTP_OK });
    }
    if (pathname === "/_check/closed") {
      if (checkAuth(request, this.env)) {
        return Response.json({ ok: true });
      }
      return Response.json({ error: "unauthorized", ok: false }, { status: HTTP_UNAUTHORIZED });
    }
    return null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const checkRes = this.#routeChecks(request, url.pathname);
    if (checkRes !== null) {
      return checkRes;
    }
    if (url.pathname === "/_fabric") {
      return respondFabric(this.env, request, url);
    }
    if (url.pathname.startsWith("/api/")) {
      return this.#routeApi(request, url.pathname);
    }
    return Response.json({ error: "not found", ok: false, pathname: url.pathname }, { status: HTTP_NOT_FOUND });
  }
}

export { App };
