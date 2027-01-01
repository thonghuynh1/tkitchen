import {
  buildFacetConfig,
  checkCandidateFacet,
  errorDetail,
  facetKey,
  normalizeMount,
  readObjectField,
  safeCleanText,
  stripMount,
  validatePublishPayload,
} from "./boot-gates.js";
import { checkRequestedCapability, checkViewerAccess, formatAppSummary, listHostCapabilities } from "./boot-policy.js";
import {
  ensureBootSchema,
  insertVersionWithAssets,
  selectActiveVersion,
  selectVersionByTag,
  tryServePublishedAsset,
} from "./boot-assets.js";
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
      ensureBootSchema(this.ctx.storage.sql);
    });
  }

  #loadClass(mount, cacheTag, files) {
    return this.env.LOADER.get(`fabric/${facetKey(mount)}/${cacheTag}`, () =>
      buildFacetConfig({ cacheTag, files, hostEnv: this.env, hostExports: this.ctx.exports, mount }),
    ).getDurableObjectClass("App");
  }

  #getActiveVersion(mount) {
    return selectActiveVersion(this.ctx.storage.sql, mount);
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
      return { active, facet: current.facet, versionNumber: active.id };
    }
    const facet = this.#swapFacet(mount, active.id, JSON.parse(active.files_json));
    return { active, facet, versionNumber: active.id };
  }

  #insertVersionRow(mount, payload, now) {
    return insertVersionWithAssets({
      assets: readObjectField(payload, "assets"),
      author: safeCleanText(payload.author, "local-owner"),
      files: payload.files,
      mount,
      note: safeCleanText(payload.note, "publish"),
      now,
      spaFallback: readObjectField(payload, "spaFallback") === true,
      sql: this.ctx.storage.sql,
    });
  }

  async listApps() {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT a.mount, a.active_version, a.updated_at, v.note, v.author FROM apps a JOIN versions v ON v.id = a.active_version ORDER BY length(a.mount) DESC, a.mount ASC",
      )
      .toArray();
    return rows.map((row) => formatAppSummary(this.env, row));
  }

  async listCapabilities() {
    return listHostCapabilities(this.env);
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

  async getSource(mount, versionTag) {
    const clean = normalizeMount(mount);
    if (clean === null) {
      return null;
    }
    const row = selectVersionByTag(this.ctx.storage.sql, clean, versionTag);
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

  #validatePublishRequest(payload) {
    const checked = validatePublishPayload(payload);
    if (!checked.ok) {
      return checked;
    }
    const capCheck = checkRequestedCapability(this.env, checked.mount, readObjectField(payload, "requiresCapability"));
    if (!capCheck.ok) {
      return capCheck;
    }
    return checked;
  }

  async publish(payload) {
    const startedAt = Date.now();
    const checked = this.#validatePublishRequest(payload);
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

  async #serveLoadedMount(ctx) {
    const subPath = stripMount(ctx.url, ctx.mount).pathname;
    const assetRes = tryServePublishedAsset({
      active: ctx.loaded.active,
      request: ctx.request,
      sql: this.ctx.storage.sql,
      subPath,
    });
    if (assetRes !== null) {
      return assetRes;
    }
    return forwardToFacet({
      facet: ctx.loaded.facet,
      mount: ctx.mount,
      request: ctx.request,
      url: ctx.url,
      versionNumber: ctx.loaded.versionNumber,
    });
  }

  async #serveMatchedMount(mount, request, url) {
    const access = await checkViewerAccess(request, this.env, mount);
    if (!access.ok) {
      return Response.json({ error: access.error, ok: false }, { status: access.status });
    }
    const loaded = this.#ensureFacet(mount);
    if (loaded === null) {
      return Response.json({ error: "App version missing", ok: false }, { status: HTTP_INTERNAL });
    }
    return this.#serveLoadedMount({ loaded, mount, request, url });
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
    return this.#serveMatchedMount(match.mount, request, url);
  }
}

const edgeEntry = {
  async fetch(request, env) {
    return routeEdgeRequest(request, env);
  },
};

export { MemoryR2Gateway } from "./memory-gateway.js";
export { Boot };
export default edgeEntry;
