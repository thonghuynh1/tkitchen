import { sampleFeedbackSnapshot, verifyFeedbackWriteBack } from "./verify-memory-feedback.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { verifyJwtAuth } from "./verify-auth.mjs";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const FIRST = 0;
const ONE = 1;
const DAYS_WINDOW = 30;
const FULL_LENGTH = 25;
const SAMPLE_SID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_MID = "22222222-2222-4222-8222-222222222222";
const SAMPLE_EID = "33333333-3333-4333-8333-333333333333";

function customSandboxCode(edition) {
  return [
    'import { DurableObject } from "cloudflare:workers";',
    "export class App extends DurableObject {",
    "  fetch(request) {",
    "    const url = new URL(request.url);",
    '    if (url.pathname === "/_check/works") { return Response.json({ ok: true }); }',
    '    if (url.pathname === "/_check/closed") {',
    '      if (request.headers.get("x-probe-enforce-auth") === "1") { return Response.json({ ok: false }, { status: 401 }); }',
    "      return Response.json({ ok: true });",
    "    }",
    `    return Response.json({ edition: "${edition}", ok: true });`,
    "  }",
    "}",
  ].join("\n");
}

function customAssets(edition) {
  return {
    "assets/app.js": `window.DEMO_EDITION = "${edition}";`,
    "index.html": '<!doctype html><html><body><script src="/assets/app.js"></script></body></html>',
  };
}

async function publishCustom(ctx, edition, extra) {
  const payload = {
    assets: customAssets(edition),
    author: "verify",
    files: { "index.js": customSandboxCode(edition) },
    mount: "/custom-demo",
    note: `custom ${edition}`,
    spaFallback: true,
    ...extra,
  };
  return ctx.fetchJson(`${ctx.baseUrl}/_kernel/publish`, {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

async function verifyCustomShell(baseUrl) {
  const shellRes = await fetch(`${baseUrl}/custom-demo/subpage`, { headers: { accept: "text/html" } });
  assert.equal(shellRes.status, HTTP_OK);
  const shellHtml = await shellRes.text();
  assert.equal(shellHtml.includes('"/custom-demo/assets/app.js"'), true);
}

async function verifySandboxPermissions(ctx) {
  const capDenied = await publishCustom(ctx, "bad-cap", { requiresCapability: "ainho-r2" });
  assert.equal(capDenied.status, HTTP_FORBIDDEN);
  const pubV1 = await publishCustom(ctx, "v1", {});
  assert.equal(pubV1.status, HTTP_OK, JSON.stringify(pubV1.body));
  const noAuth = await fetch(`${ctx.baseUrl}/custom-demo/api/ping`, { headers: { "x-probe-enforce-auth": "1" } });
  assert.equal(noAuth.status, HTTP_UNAUTHORIZED);
  await verifyCustomShell(ctx.baseUrl);
  return pubV1.body.version;
}

async function verifyAtomicAssetRollback(ctx, v1Version) {
  const pubV2 = await publishCustom(ctx, "v2", {});
  assert.equal(pubV2.status, HTTP_OK);
  const jsV2Res = await fetch(`${ctx.baseUrl}/custom-demo/assets/app.js`);
  const jsV2 = await jsV2Res.text();
  assert.equal(jsV2.includes("v2"), true);
  const rb = await ctx.fetchJson(`${ctx.baseUrl}/_kernel/rollback`, {
    body: JSON.stringify({ mount: "/custom-demo", version: v1Version }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(rb.body.ok, true);
  const jsV1Res = await fetch(`${ctx.baseUrl}/custom-demo/assets/app.js`);
  const jsV1 = await jsV1Res.text();
  assert.equal(jsV1.includes("v1"), true);
}

function sampleSessionRow() {
  return {
    ended_at: "2027-01-01T00:01:00Z",
    id: SAMPLE_SID,
    machine: "HOME-PC",
    message_count: ONE,
    model: "claude-sonnet",
    project: "demo",
    source: "pi",
    started_at: "2027-01-01T00:00:00Z",
    title: "Durable Memory Session",
    title_source: "metadata",
  };
}

function sampleSessionDoc() {
  return {
    contents: { [`message:${SAMPLE_MID}`]: "full message body from R2" },
    items: [
      {
        calls: [],
        kind: "message",
        role: "user",
        text: {
          full_length: FULL_LENGTH,
          preview: "full message...",
          ref: { id: SAMPLE_MID, kind: "message" },
          truncated: true,
        },
        timestamp: "2027-01-01T00:00:00Z",
        turn: FIRST,
      },
    ],
    session: sampleSessionRow(),
    turn_count: ONE,
    version: ONE,
  };
}

function samplePulseSnapshot() {
  return {
    synced_by: "HOME-PC",
    updated_at: "2027-01-01T00:02:00Z",
    version: ONE,
    windows: {
      30: {
        days: DAYS_WINDOW,
        hit_candidates: [{ hit_key: "k1", is_muted: false }],
        lessons: [],
        missed_memories: [],
        model_scoreboard: [],
        muted_hits: [],
        recent_events: [{ hit_keys: ["k1"], id: SAMPLE_EID, is_muted: false, user_verdict: null }],
        totals: {
          events: ONE,
          followed: FIRST,
          helpful: FIRST,
          injected: ONE,
          lessons: FIRST,
          missed: FIRST,
          muted: FIRST,
          noise: FIRST,
          would_inject: ONE,
        },
      },
    },
  };
}

async function seedMemoryObject(fetchJson, baseUrl, entry) {
  const res = await fetchJson(`${baseUrl}/memory/api/dev/seed`, {
    body: JSON.stringify(entry),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.body.ok, true);
}

async function seedSampleR2(fetchJson, baseUrl) {
  await seedMemoryObject(fetchJson, baseUrl, { key: `web/sessions/${SAMPLE_SID}.json`, payload: sampleSessionDoc() });
  await seedMemoryObject(fetchJson, baseUrl, {
    key: "web/sessions-index.json",
    payload: {
      fingerprints: { [SAMPLE_SID]: "fp1" },
      sessions: [sampleSessionRow()],
      synced_by: "HOME-PC",
      updated_at: "2027-01-01T00:02:00Z",
      version: ONE,
    },
  });
  await seedMemoryObject(fetchJson, baseUrl, { key: "web/pulse-snapshot.json", payload: samplePulseSnapshot() });
  await seedMemoryObject(fetchJson, baseUrl, {
    key: "web/workers-snapshot.json",
    payload: sampleFeedbackSnapshot(SAMPLE_SID),
  });
}

async function verifySessionReads(fetchJson, baseUrl) {
  const listRes = await fetchJson(`${baseUrl}/memory/api/sessions?page=1`);
  assert.equal(listRes.status, HTTP_OK);
  assert.equal(listRes.body.total, ONE);
  const itemsRes = await fetchJson(`${baseUrl}/memory/api/sessions/${SAMPLE_SID}/items?after_turn=-1`);
  assert.equal(itemsRes.status, HTTP_OK);
  assert.equal(itemsRes.body.items.length, ONE);
  const contentRes = await fetchJson(`${baseUrl}/memory/api/content/message/${SAMPLE_MID}`);
  assert.equal(contentRes.status, HTTP_OK);
  assert.equal(contentRes.body.text, "full message body from R2");
}

async function verifyPulseWriteBack(fetchJson, baseUrl) {
  const fbRes = await fetchJson(`${baseUrl}/memory/api/pulse/feedback`, {
    body: JSON.stringify({ event_id: SAMPLE_EID, verdict: "helpful" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(fbRes.status, HTTP_OK);
  const muteRes = await fetchJson(`${baseUrl}/memory/api/pulse/mute`, {
    body: JSON.stringify({ hit_key: "k1", muted: true }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(muteRes.status, HTTP_OK);
  const pulseRes = await fetchJson(`${baseUrl}/memory/api/pulse?days=30`);
  assert.equal(pulseRes.status, HTTP_OK);
  assert.equal(pulseRes.body.recent_events[FIRST].user_verdict, "helpful");
  assert.equal(pulseRes.body.totals.helpful, ONE);
  assert.equal(pulseRes.body.totals.muted, ONE);
}

async function verifyMemoryShellAndData(ctx) {
  const shellRes = await fetch(`${ctx.baseUrl}/memory/pulse`, { headers: { accept: "text/html" } });
  assert.equal(shellRes.status, HTTP_OK);
  const shellHtml = await shellRes.text();
  assert.equal(shellHtml.includes('"/memory/assets/'), true);
  await seedSampleR2(ctx.fetchJson, ctx.baseUrl);
  await verifySessionReads(ctx.fetchJson, ctx.baseUrl);
  await verifyPulseWriteBack(ctx.fetchJson, ctx.baseUrl);
  await verifyFeedbackWriteBack(ctx.fetchJson, ctx.baseUrl);
}

async function verifyAinhoSelfPublish(ctx) {
  const publishScript = path.resolve(ctx.fabricRoot, "..", "..", "aiNho", "fabric", "publish.mjs");
  if (!existsSync(publishScript)) {
    return;
  }
  const mod = await import(pathToFileURL(publishScript).href);
  const payload = await mod.buildMemoryPublishPayload();
  const pubRes = await ctx.fetchJson(`${ctx.baseUrl}/_kernel/publish`, {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(pubRes.status, HTTP_OK, JSON.stringify(pubRes.body));
  await verifyMemoryShellAndData(ctx);
}

async function verifyMemoryModeC2(ctx) {
  await verifyJwtAuth(ctx.baseUrl);
  const v1Version = await verifySandboxPermissions(ctx);
  await verifyAtomicAssetRollback(ctx, v1Version);
  await verifyAinhoSelfPublish(ctx);
}

export { verifyMemoryModeC2 };
