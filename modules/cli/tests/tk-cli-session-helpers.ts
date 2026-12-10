import type { Actor, PlanId, StoredSessionFacts } from "../../plans/index.ts";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import type { TkServer } from "../../board-http/index.ts";
import { isCardId } from "../../cards/index.ts";
import { startTkServer } from "../../board-http/adapters.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const TOKEN = "cli-planner-token-0001-secret";
const PLAN = "plan-0001";
const MAX_RUNS = 3;
const FIRST_REV = 1;
const NO_REV = 0;
const ROLE_TAG_START = 0;
const ROLE_TAG_END = 4;
const OLD_MTIME = new Date("2026-12-08T00:00:00.000Z");
const NEW_MTIME = new Date("2026-12-08T00:05:00.000Z");
const FINAL_TOKENS = 4321;

const NEWER_SESSION_BODY = [
  '{"type":"session","version":3,"id":"sess-newest"}',
  '{"type":"model_change","provider":"openai-codex","modelId":"gpt-5"}',
  '{"type":"message","message":{"role":"assistant","usage":{"totalTokens":1000}}}',
  '{"type":"model_change","provider":"anthropic","modelId":"claude-sonnet-4-5"}',
  `{"type":"message","message":{"role":"assistant","usage":{"totalTokens":${String(FINAL_TOKENS)}}}}`,
].join("\n");

interface FsOps {
  readonly mkdir: (dir: string, options: Readonly<{ readonly recursive: boolean }>) => Promise<string | undefined>;
  readonly utimes: (file: string, atime: Readonly<Date>, mtime: Readonly<Date>) => Promise<void>;
  readonly writeFile: (file: string, data: string, encoding: "utf8") => Promise<void>;
}

interface ServerOptions {
  readonly role?: "planner" | "verifier";
  readonly saveRev?: boolean;
  readonly token?: string;
}

function branded<Value extends string>(guard: (text: string) => text is Value, text: string): Value {
  if (!guard(text)) {
    throw new Error(`bad id in test: ${text}`);
  }
  return text;
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return {};
}

function jsonOf(text: string): Readonly<Record<string, unknown>> {
  if (text.trim() === "") {
    return {};
  }
  const value: unknown = JSON.parse(text);
  return recordOf(value);
}

function maybeSeedRev(store: Readonly<SqlitePlanStore>, saveRev: boolean | undefined): void {
  if (saveRev === true) {
    store.save({
      at: AT,
      baseRev: NO_REV,
      by: { id: userIdFromGithub(FIRST_REV), kind: "owner" },
      draft: { body: "Plan body", steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }] },
      incorporates: [],
      planId: branded(isPlanId, PLAN),
    });
  }
}

function roleStore(dir: string, options: ServerOptions): SqlitePlanStore {
  const role = options.role ?? "planner";
  const store = new SqlitePlanStore(`${dir}/kitchen.db`);
  const planId = branded(isPlanId, PLAN);
  const owner: Actor = { id: userIdFromGithub(FIRST_REV), kind: "owner" };
  store.open({ at: AT, by: owner, cardId: branded(isCardId, "card-0001"), id: planId, repo: null });
  maybeSeedRev(store, options.saveRev);
  store.enqueueWork({
    at: AT,
    brief: null,
    executor: null,
    id: branded(isWorkId, `work-cli-${role}`),
    planId,
    requestedBy: "judge-session-1",
    resumeFrom: null,
    rev: FIRST_REV,
    role,
    stepKey: null,
  });
  const runId = branded(isRunId, `runsession${role.slice(ROLE_TAG_START, ROLE_TAG_END)}01`);
  store.claimNextWork({ at: AT, maxRuns: MAX_RUNS, runId, token: options.token ?? TOKEN });
  return store;
}

async function openServer(store: Readonly<SqlitePlanStore>): Promise<TkServer> {
  const wakes: PlanId[] = [];
  return startTkServer({
    clock: { now: () => new Date(AT) },
    hasMemberAnswer: (claim) => claim.member === "github:2" && claim.answer === "yes",
    onWrite: (planId) => {
      wakes.push(planId);
    },
    store,
  });
}

async function gunzipText(bytes: Readonly<Uint8Array>): Promise<string> {
  const copy = new Uint8Array(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

async function decodeOrNull(blob: Readonly<Uint8Array> | null): Promise<string | null> {
  if (blob === null) {
    return null;
  }
  return gunzipText(blob);
}

async function seedTwoSessionFiles(dir: string, fsOps: FsOps): Promise<string> {
  const sessionDir = `${dir}/sessions`;
  await fsOps.mkdir(sessionDir, { recursive: true });
  const olderFile = `${sessionDir}/older.jsonl`;
  const newerFile = `${sessionDir}/newer.jsonl`;
  await fsOps.writeFile(olderFile, '{"type":"session","version":3,"id":"sess-old"}\n', "utf8");
  await fsOps.writeFile(newerFile, NEWER_SESSION_BODY, "utf8");
  await fsOps.utimes(olderFile, OLD_MTIME, OLD_MTIME);
  await fsOps.utimes(newerFile, NEW_MTIME, NEW_MTIME);
  return sessionDir;
}

async function makeEmptySessionDir(dir: string, fsOps: FsOps): Promise<string> {
  const sessionDir = `${dir}/empty-sessions`;
  await fsOps.mkdir(sessionDir, { recursive: true });
  return sessionDir;
}

async function readUploadedSession(
  store: Readonly<SqlitePlanStore>,
  planRaw: string,
): Promise<{
  readonly decoded: string | null;
  readonly facts: StoredSessionFacts | null;
  readonly runId: string | null;
}> {
  const planId = branded(isPlanId, planRaw);
  const [run] = store.listRuns(planId);
  if (!run) {
    return { decoded: null, facts: null, runId: null };
  }
  const decoded = await decodeOrNull(store.readRunSession(run.id));
  return { decoded, facts: store.lastFinishedPlannerSession(planId), runId: run.id };
}

export {
  FINAL_TOKENS,
  FIRST_REV,
  MAX_RUNS,
  NEWER_SESSION_BODY,
  NO_REV,
  PLAN,
  TOKEN,
  branded,
  jsonOf,
  makeEmptySessionDir,
  openServer,
  readUploadedSession,
  roleStore,
  seedTwoSessionFiles,
};
export type { FsOps, ServerOptions };
