import {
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
} from "./projections-helpers.js";
import { DurableObject } from "cloudflare:workers";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const ZERO = 0;
const EDITION = "v1-projections";
const PUBLISH_ROUTE = /^\/api\/plans\/(?<slug>[^/]+)\/publish$/u;
const DECISIONS_ROUTE = /^\/api\/plans\/(?<slug>[^/]+)\/decisions$/u;
const PLAN_ROUTE = /^\/api\/plans\/(?<slug>[^/]+)$/u;

class App extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS plans (slug TEXT PRIMARY KEY, spec_json TEXT NOT NULL, coverage_json TEXT, decisions_json TEXT, live_json TEXT, updated_at TEXT NOT NULL)",
      );
    });
  }

  #listPlans() {
    const startedAt = Date.now();
    const rows = this.ctx.storage.sql
      .exec("SELECT slug, spec_json, coverage_json, decisions_json FROM plans ORDER BY updated_at DESC")
      .toArray();
    const items = rows.map((row) => {
      const spec = JSON.parse(row.spec_json);
      return summarizePlan({
        coverage: parseOptionalJson(row.coverage_json),
        decisions: parseOptionalJson(row.decisions_json) ?? defaultDecisions(row.slug, spec),
        slug: row.slug,
        spec,
      });
    });
    return Response.json({ items, scanMs: Date.now() - startedAt });
  }

  #existingDecisions(slug, body) {
    const incoming = readObj(body, "decisions");
    if (incoming !== null) {
      return JSON.stringify(incoming);
    }
    const rows = this.ctx.storage.sql.exec("SELECT decisions_json FROM plans WHERE slug = ?", slug).toArray();
    if (rows.length > ZERO && rows[ZERO].decisions_json) {
      return rows[ZERO].decisions_json;
    }
    return JSON.stringify(defaultDecisions(slug, readObj(body, "spec")));
  }

  async #publishPlan(slug, request) {
    const body = await request.json().catch(() => null);
    const spec = readObj(body, "spec");
    if (!isValidSpecShape(spec)) {
      return Response.json(
        { error: "valid plan.spec.json (meta.schemaVersion='0.1' and meta.targets[]) required", ok: false },
        { status: HTTP_BAD_REQUEST },
      );
    }
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO plans (slug, spec_json, coverage_json, decisions_json, live_json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET spec_json = excluded.spec_json, coverage_json = excluded.coverage_json, decisions_json = excluded.decisions_json, live_json = excluded.live_json, updated_at = excluded.updated_at",
      slug,
      JSON.stringify(spec),
      stringifyOptional(readObj(body, "coverage")),
      this.#existingDecisions(slug, body),
      stringifyOptional(readObj(body, "live")),
      now,
    );
    return Response.json({ ok: true, slug, updatedAt: now });
  }

  async #saveDecisions(slug, request) {
    const body = await request.json().catch(() => null);
    if (readObj(body, "resolved") === null) {
      return Response.json({ error: "invalid decisions", ok: false }, { status: HTTP_BAD_REQUEST });
    }
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "UPDATE plans SET decisions_json = ?, updated_at = ? WHERE slug = ?",
      JSON.stringify({ ...body, updatedAt: readStr(body, "updatedAt", now) }),
      now,
      slug,
    );
    return Response.json({ ok: true, path: `facet://projections/${slug}/plan.decisions.json` });
  }

  #getPlan(slug) {
    const rows = this.ctx.storage.sql
      .exec("SELECT slug, spec_json, coverage_json, decisions_json, live_json FROM plans WHERE slug = ?", slug)
      .toArray();
    if (rows.length === ZERO) {
      return Response.json({ error: `Unknown plan '${slug}'` }, { status: HTTP_NOT_FOUND });
    }
    const row = rows[ZERO];
    const spec = JSON.parse(row.spec_json);
    return Response.json({
      coverage: parseOptionalJson(row.coverage_json),
      decisions: parseOptionalJson(row.decisions_json) ?? defaultDecisions(slug, spec),
      live: parseOptionalJson(row.live_json),
      spec,
    });
  }

  async #routePutSlug(request, pathname) {
    const pubSlug = readSlugGroup(PUBLISH_ROUTE, pathname);
    if (pubSlug !== null) {
      return this.#publishPlan(pubSlug, request);
    }
    const decSlug = readSlugGroup(DECISIONS_ROUTE, pathname);
    if (decSlug !== null) {
      return this.#saveDecisions(decSlug, request);
    }
    return null;
  }

  #deletePlan(slug) {
    this.ctx.storage.sql.exec("DELETE FROM plans WHERE slug = ?", slug);
    return Response.json({ deleted: slug, ok: true });
  }

  #routeReadOrDelete(method, slug) {
    if (method === "GET") {
      return this.#getPlan(slug);
    }
    if (method === "DELETE") {
      return this.#deletePlan(slug);
    }
    return null;
  }

  async #routePlanSlug(request, pathname) {
    if (request.method === "PUT") {
      const putRes = await this.#routePutSlug(request, pathname);
      if (putRes !== null) {
        return putRes;
      }
    }
    const slug = readSlugGroup(PLAN_ROUTE, pathname);
    if (slug !== null) {
      const res = this.#routeReadOrDelete(request.method, slug);
      if (res !== null) {
        return res;
      }
    }
    return Response.json({ error: "not found", ok: false }, { status: HTTP_NOT_FOUND });
  }

  #routeStaticApi(request, pathname) {
    if (request.method !== "GET") {
      return null;
    }
    if (pathname === "/api/events") {
      return new Response("retry: 30000\n: connected\n\n", {
        headers: { "cache-control": "no-cache", "content-type": "text/event-stream; charset=utf-8" },
      });
    }
    if (pathname === "/api/plans/index") {
      return this.#listPlans();
    }
    return null;
  }

  async #routeApi(request, pathname) {
    if (!checkAuth(request, this.env)) {
      return Response.json({ error: "unauthorized", ok: false }, { status: HTTP_UNAUTHORIZED });
    }
    return this.#routeStaticApi(request, pathname) ?? this.#routePlanSlug(request, pathname);
  }

  #routeChecks(request, pathname) {
    if (pathname === "/_check/works") {
      const count = this.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM plans").one().c;
      return Response.json(
        { app: "code-viewer-projections", edition: EDITION, ok: true, plans: count },
        { status: HTTP_OK },
      );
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
      return respondFabric({ edition: EDITION, env: this.env, request, url });
    }
    if (url.pathname.startsWith("/api/")) {
      return this.#routeApi(request, url.pathname);
    }
    return Response.json({ error: "not found", ok: false, pathname: url.pathname }, { status: HTTP_NOT_FOUND });
  }
}

export { App };
