import { DRAFT, FIRST_REV, NO_REV, PLAN, RECORDED_ANSWER, RECORDED_MEMBER, snapshot, tk } from "./tk-fixture.ts";
import { grantPlanner, impersonationStatuses, loadAndCheckout } from "./tk-findings-helpers.ts";
import type { RunId } from "../../plans/index.ts";
import type { TkWorld } from "./tk-fixture.ts";

const PLANNER_TOKEN = "planner-token-0001-secret";
const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_FORBIDDEN = 403;
const STATUS_CONFLICT = 409;
const STATUS_PAYLOAD_TOO_LARGE = 413;
const ONE_AND_HALF_MB = 1_572_864;
const TWENTY_ONE_MB = 22_020_096;
const OVER_ONE_MIB = 1_100_000;
const SAMPLE_TOKENS = 42_000;
const ZERO = 0;
const ONE = 1;
const CHUNK_LIMIT = 65_536;

interface UploadReply {
  readonly body: Readonly<Record<string, unknown>>;
  readonly status: number;
}

function pseudoRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let offset = ZERO; offset < length; offset += CHUNK_LIMIT) {
    const end = Math.min(offset + CHUNK_LIMIT, length);
    crypto.getRandomValues(bytes.subarray(offset, end));
  }
  return bytes;
}

async function gzipBytes(bytes: Readonly<Uint8Array>): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipBytes(bytes: Readonly<Uint8Array>): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function recordFromJson(parsed: unknown): Readonly<Record<string, unknown>> {
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    return Object.fromEntries(Object.entries(parsed));
  }
  return {};
}

async function uploadSession(
  world: Readonly<TkWorld>,
  body: Readonly<Uint8Array>,
  headers: Readonly<Record<string, string>>,
): Promise<UploadReply> {
  const response = await fetch(`${world.server.url}/v1/tk/plans/${PLAN}/work/session`, {
    body: new Uint8Array(body),
    headers: { authorization: `Bearer ${PLANNER_TOKEN}`, ...headers },
    method: "POST",
  });
  return { body: recordFromJson(await response.json()), status: response.status };
}

function plannerRunId(world: Readonly<TkWorld>): RunId {
  grantPlanner(world);
  const [run] = world.store.listRuns(PLAN);
  if (!run) {
    throw new Error("planner run was not created");
  }
  return run.id;
}

function equalBytes(left: Readonly<Uint8Array>, right: Readonly<Uint8Array>): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = ZERO; index < left.length; index += ONE) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

async function decodeStored(stored: Readonly<Uint8Array> | null): Promise<Uint8Array> {
  if (stored === null) {
    return new Uint8Array();
  }
  return gunzipBytes(stored);
}

async function verifyLargeSessionUpload(world: Readonly<TkWorld>): Promise<{
  readonly compressedOverCap: boolean;
  readonly facts: ReturnType<TkWorld["store"]["lastFinishedPlannerSession"]>;
  readonly finishedStatus: number;
  readonly roundTripMatches: boolean;
  readonly runId: RunId;
  readonly uploaded: UploadReply;
}> {
  const runId = plannerRunId(world);
  const payload = pseudoRandomBytes(ONE_AND_HALF_MB);
  const compressed = await gzipBytes(payload);
  const uploaded = await uploadSession(world, compressed, {
    "x-context-tokens": String(SAMPLE_TOKENS),
    "x-executor": "pi",
    "x-model": "anthropic/claude-sonnet-4-5",
    "x-session-id": "sess-15mb",
  });
  const decoded = await decodeStored(world.store.readRunSession(runId));
  const finished = await tk(world, { route: "work/finish", token: PLANNER_TOKEN });
  return {
    compressedOverCap: compressed.length > ONE_AND_HALF_MB,
    facts: world.store.lastFinishedPlannerSession(PLAN),
    finishedStatus: finished.status,
    roundTripMatches: equalBytes(decoded, payload),
    runId,
    uploaded,
  };
}

async function verifyOversizedUpload(world: Readonly<TkWorld>): Promise<{
  readonly finished: Awaited<ReturnType<typeof tk>>;
  readonly runId: RunId;
  readonly storedAfter: Uint8Array | null;
  readonly uploadStatus: number;
}> {
  const runId = plannerRunId(world);
  const oversized = new Uint8Array(TWENTY_ONE_MB);
  const uploaded = await uploadSession(world, oversized, {
    "x-context-tokens": "100",
    "x-executor": "pi",
    "x-model": "anthropic/claude-sonnet-4-5",
    "x-session-id": "sess-21mb",
  });
  const finished = await tk(world, { route: "work/finish", token: PLANNER_TOKEN });
  return {
    finished,
    runId,
    storedAfter: world.store.readRunSession(runId),
    uploadStatus: uploaded.status,
  };
}

async function uploadMalformedGzip(world: Readonly<TkWorld>): Promise<{
  readonly status: number;
  readonly stored: Uint8Array | null;
}> {
  const runId = plannerRunId(world);
  const uploaded = await uploadSession(world, new TextEncoder().encode("not-valid-gzip"), {
    "x-context-tokens": "100",
    "x-executor": "pi",
    "x-model": "anthropic/claude-sonnet-4-5",
    "x-session-id": "sess-bad-gzip",
  });
  return { status: uploaded.status, stored: world.store.readRunSession(runId) };
}

async function uploadWithoutExecutor(world: Readonly<TkWorld>): Promise<{
  readonly status: number;
  readonly stored: Uint8Array | null;
}> {
  const runId = plannerRunId(world);
  const compressed = await gzipBytes(new TextEncoder().encode("{}\n"));
  const uploaded = await uploadSession(world, compressed, {
    "x-context-tokens": "100",
    "x-model": "anthropic/claude-sonnet-4-5",
    "x-session-id": "sess-no-exec",
  });
  return { status: uploaded.status, stored: world.store.readRunSession(runId) };
}

async function saveOverOneMibJson(world: Readonly<TkWorld>): Promise<number> {
  grantPlanner(world);
  const bigBody = { baseRev: NO_REV, draft: { body: "x".repeat(OVER_ONE_MIB), steps: DRAFT.steps } };
  const saved = await tk(world, { body: bigBody, route: "plan/save", token: PLANNER_TOKEN });
  return saved.status;
}

async function checkImpersonation(world: Readonly<TkWorld>): Promise<{
  readonly before: unknown;
  readonly beforeWakes: number;
  readonly check: readonly unknown[];
}> {
  const asked = await tk(world, {
    body: { options: ["yes", "no"], recommended: "yes", text: "Ship it?" },
    route: "question/add",
    token: PLANNER_TOKEN,
  });
  const anonymous = await tk(world, {
    body: { answer: "yes", number: FIRST_REV },
    route: "question/answer",
    token: PLANNER_TOKEN,
  });
  const before = snapshot(world);
  const beforeWakes = world.wakes.length;
  const imp = await impersonationStatuses(world);
  return { before, beforeWakes, check: [asked.status, anonymous.status, imp, snapshot(world), world.wakes.length] };
}

function expectedLargeSession(runId: RunId): Readonly<Record<string, unknown>> {
  return {
    compressedOverCap: true,
    facts: {
      contextTokens: SAMPLE_TOKENS,
      executor: "pi",
      model: "anthropic/claude-sonnet-4-5",
      runId,
      sessionKey: "sess-15mb",
    },
    finishedStatus: STATUS_OK,
    roundTripMatches: true,
    runId,
    uploaded: { body: { ok: true, runId, sessionId: "sess-15mb" }, status: STATUS_OK },
  };
}

function expectedOversizedSession(runId: RunId): Readonly<Record<string, unknown>> {
  return {
    finished: { body: { concern: null, ok: true, outcome: "clean", runId }, status: STATUS_OK },
    runId,
    storedAfter: null,
    uploadStatus: STATUS_PAYLOAD_TOO_LARGE,
  };
}

async function driveRevokedRefused(world: Readonly<TkWorld>): Promise<{
  readonly finishedStatus: number;
  readonly revokedStatus: number;
  readonly settled: unknown;
  readonly snapshotAfter: unknown;
  readonly wakes: readonly string[];
}> {
  const finished = await tk(world, { route: "work/finish", token: PLANNER_TOKEN });
  const settled = snapshot(world);
  const revoked = await tk(world, {
    body: { baseRev: NO_REV, draft: DRAFT },
    route: "plan/save",
    token: PLANNER_TOKEN,
  });
  return {
    finishedStatus: finished.status,
    revokedStatus: revoked.status,
    settled,
    snapshotAfter: snapshot(world),
    wakes: world.wakes,
  };
}

async function driveQuestionsAndLoads(world: Readonly<TkWorld>): Promise<{
  readonly actual: readonly unknown[];
  readonly expected: readonly unknown[];
}> {
  const pre = await checkImpersonation(world);
  const body = { answer: RECORDED_ANSWER, number: FIRST_REV, onBehalfOf: RECORDED_MEMBER };
  const answered = await tk(world, { body, route: "question/answer", token: PLANNER_TOKEN });
  const again = await tk(world, { body, route: "question/answer", token: PLANNER_TOKEN });
  const { checkout, loaded } = await loadAndCheckout(world);
  const text = JSON.stringify(loaded.body);
  return {
    actual: [
      pre.check,
      [answered.status, again.status],
      loaded.body["ok"],
      text.includes("Ship it?"),
      text.includes(RECORDED_MEMBER),
      JSON.stringify(checkout.body) === text,
    ],
    expected: [
      [STATUS_OK, STATUS_BAD_REQUEST, [STATUS_FORBIDDEN, STATUS_FORBIDDEN], pre.before, pre.beforeWakes],
      [STATUS_OK, STATUS_CONFLICT],
      true,
      true,
      true,
      true,
    ],
  };
}

export {
  driveQuestionsAndLoads,
  driveRevokedRefused,
  expectedLargeSession,
  expectedOversizedSession,
  saveOverOneMibJson,
  uploadMalformedGzip,
  uploadWithoutExecutor,
  verifyLargeSessionUpload,
  verifyOversizedUpload,
};
