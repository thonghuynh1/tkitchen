import {
  checkCandidateFacet,
  errorDetail,
  facetKey,
  normalizeMount,
  readObjectField,
  safeCleanText,
  toModules,
  validatePublishPayload,
} from "./boot-gates.js";
import { forwardToFacet, isMountMatch, routeEdgeRequest } from "./boot-helpers.js";
import { DurableObject } from "cloudflare:workers";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_INTERNAL = 500;
const ID_SLICE = 12;
const ZERO = 0;

class Boot extends DurableObject {
  live = new Map();

  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS apps (mount TEXT PRIMARY KEY, active_version INTEGER NOT NULL, updated_at TEXT NOT NULL)",
      );
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, mount TEXT NOT NULL, files_json TEXT NOT NULL, note TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL)",
      );
    });
  }

  #loadClass(mount, cacheTag, files) {
    return this.env.LOADER.get(`fabric/${facetKey(mount)}/${cacheTag}`, async () => ({
      compatibilityDate: "2026-12-27",
      env: { APP_MOUNT: mount, APP_VERSION: String(cacheTag), LOCAL_DEV: this.env.LOCAL_DEV ?? "false" },
      mainModule: "index.js",
      modules: toModules(files),
    })).getDurableObjectClass("App");
  }

  #getActiveVersion(mount) {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT v.id, v.mount, v.files_json, v.note, v.author, v.created_at FROM apps a JOIN versions v ON v.id = a.active_version WHERE a.mount = ?",
        mount,
      )
      .toArray();
    if (rows.length > ZERO) {
      return rows[ZERO];
    }
    return null;
  }

  #tryCloneLive(mount, checkName) {
    if (this.#getActiveVersion(mount) === null || !this.live.has(mount)) {
      return false;
    }
    try {
      this.ctx.facets.clone(facetKey(mount), checkName);
      return true;
    } catch {
      return false;
    }
  }

  #deleteCheckFacet(checkName) {
    try {
      this.ctx.facets.delete(checkName);
    } catch {
      this.live.delete(checkName);
    }
  }

  async #evaluateCandidate(args) {
    const CandidateClass = this.#loadClass(args.mount, args.checkName, args.files);
    const checkFacet = this.ctx.facets.get(args.checkName, () => ({ class: CandidateClass }));
    const checked = await checkCandidateFacet(checkFacet);
    if (checked.ok) {
      return { clonedLiveDb: args.clonedLiveDb, ok: true };
    }
    return checked;
  }

  async #runPublishGates(mount, files) {
    const checkName = `check-${crypto.randomUUID().replaceAll("-", "").slice(ZERO, ID_SLICE)}`;
    const clonedLiveDb = this.#tryCloneLive(mount, checkName);
    try {
      return await this.#evaluateCandidate({ checkName, clonedLiveDb, files, mount });
    } catch (error) {
      return { detail: errorDetail(error), gate: "boot", ok: false };
    } finally {
      this.#deleteCheckFacet(checkName);
    }
  }

  #swapFacet(mount, versionNumber, files) {
    const key = facetKey(mount);
    try {
      this.ctx.facets.abort(key, new Error(`switched ${mount} to v${String(versionNumber)}`));
    } catch {
      this.live.delete(mount);
    }
    const AppClass = this.#loadClass(mount, `v${String(versionNumber)}`, files);
    const facet = this.ctx.facets.get(key, () => ({ class: AppClass }));
    this.live.set(mount, { facet, versionNumber });
    return facet;
  }

  #ensureFacet(mount) {
    const active = this.#getActiveVersion(mount);
    if (active === null) {
      return null;
    }
    const current = this.live.get(mount);
    if (current && current.versionNumber === active.id) {
      return current;
    }
    const facet = this.#swapFacet(mount, active.id, JSON.parse(active.files_json));
    return { facet, versionNumber: active.id };
  }

  #insertVersionRow(mount, payload, now) {
    const [inserted] = this.ctx.storage.sql
      .exec(
        "INSERT INTO versions (mount, files_json, note, author, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id",
        mount,
        JSON.stringify(payload.files),
        safeCleanText(payload.note, "publish"),
        safeCleanText(payload.author, "local-owner"),
        now,
      )
      .toArray();
    this.ctx.storage.sql.exec(
      "INSERT INTO apps (mount, active_version, updated_at) VALUES (?, ?, ?) ON CONFLICT(mount) DO UPDATE SET active_version = excluded.active_version, updated_at = excluded.updated_at",
      mount,
      inserted.id,
      now,
    );
    return inserted.id;
  }

  async listApps() {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT a.mount, a.active_version, a.updated_at, v.note, v.author FROM apps a JOIN versions v ON v.id = a.active_version ORDER BY length(a.mount) DESC, a.mount ASC",
      )
      .toArray();
    return rows.map((row) => ({
      activeVersion: row.active_version,
      author: row.author,
      mount: row.mount,
      note: row.note,
      updatedAt: row.updated_at,
    }));
  }

  async listVersions(mount) {
    const clean = normalizeMount(mount);
    if (clean === null) {
      return { error: "invalid mount", ok: false };
    }
    const rows = this.ctx.storage.sql
      .exec("SELECT id, mount, note, author, created_at FROM versions WHERE mount = ? ORDER BY id DESC", clean)
      .toArray();
    return { mount: clean, ok: true, versions: rows };
  }

  #selectVersionRow(clean, versionTag) {
    if (versionTag === "live") {
      return this.#getActiveVersion(clean);
    }
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT id, mount, files_json, note, author, created_at FROM versions WHERE mount = ? AND id = ?",
        clean,
        Number(versionTag),
      )
      .toArray();
    return rows[ZERO] ?? null;
  }

  async getSource(mount, versionTag) {
    const clean = normalizeMount(mount);
    if (clean === null) {
      return null;
    }
    const row = this.#selectVersionRow(clean, versionTag);
    if (row === null) {
      return null;
    }
    return {
      author: row.author,
      createdAt: row.created_at,
      files: JSON.parse(row.files_json),
      mount: row.mount,
      note: row.note,
      version: row.id,
    };
  }

  async publish(payload) {
    const startedAt = Date.now();
    const checked = validatePublishPayload(payload);
    if (!checked.ok) {
      return checked;
    }
    const gate = await this.#runPublishGates(checked.mount, checked.files);
    if (!gate.ok) {
      return {
        error: `publish rejected by '${gate.gate}' gate: ${gate.detail}`,
        gate,
        ok: false,
        status: HTTP_UNPROCESSABLE,
      };
    }
    const versionNumber = this.#insertVersionRow(checked.mount, payload, new Date().toISOString());
    this.#swapFacet(checked.mount, versionNumber, checked.files);
    return {
      clonedLiveDb: gate.clonedLiveDb,
      deployMs: Date.now() - startedAt,
      mount: checked.mount,
      ok: true,
      version: versionNumber,
    };
  }

  #applyRollbackRow(mount, row, startedAt) {
    this.ctx.storage.sql.exec(
      "UPDATE apps SET active_version = ?, updated_at = ? WHERE mount = ?",
      row.id,
      new Date().toISOString(),
      mount,
    );
    this.#swapFacet(mount, row.id, JSON.parse(row.files_json));
    return { mount, ok: true, rollbackMs: Date.now() - startedAt, version: row.id };
  }

  async rollback(payload) {
    const startedAt = Date.now();
    const mount = normalizeMount(readObjectField(payload, "mount"));
    if (mount === null) {
      return { error: "invalid mount", ok: false, status: HTTP_BAD_REQUEST };
    }
    const desiredVersion = readObjectField(payload, "version");
    const rows = this.ctx.storage.sql
      .exec("SELECT id, files_json FROM versions WHERE mount = ? AND id = ?", mount, Number(desiredVersion))
      .toArray();
    if (rows.length === ZERO) {
      return { error: `version ${String(desiredVersion)} not found for ${mount}`, ok: false, status: HTTP_NOT_FOUND };
    }
    return this.#applyRollbackRow(mount, rows[ZERO], startedAt);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const apps = await this.listApps();
    const match = apps.find((app) => isMountMatch(app.mount, url.pathname));
    if (!match) {
      return Response.json(
        { apps, error: "No dynamic app mounted for this path yet. POST /_kernel/publish first.", ok: false },
        { status: HTTP_NOT_FOUND },
      );
    }
    const loaded = this.#ensureFacet(match.mount);
    if (loaded === null) {
      return Response.json({ error: "App version missing", ok: false }, { status: HTTP_INTERNAL });
    }
    return forwardToFacet({
      facet: loaded.facet,
      mount: match.mount,
      request,
      url,
      versionNumber: loaded.versionNumber,
    });
  }
}

const edgeEntry = {
  async fetch(request, env) {
    return routeEdgeRequest(request, env);
  },
};

export { Boot };
export default edgeEntry;
