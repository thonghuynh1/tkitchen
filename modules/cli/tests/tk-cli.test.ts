import {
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
} from "./tk-cli-session-helpers.ts";
import type { FsOps, ServerOptions } from "./tk-cli-session-helpers.ts";
import { expect, it, vi } from "vitest";
import { ProcessCrash } from "../../platform/index.ts";
import type { SqlitePlanStore } from "../../plans/adapters.ts";
import { cli } from "../../testing/adapters.ts";
import { isPlanId } from "../../plans/index.ts";
import { runCli } from "../adapters.ts";

const HOME = process.getBuiltinModule("node:os").tmpdir();
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const CLEANUP_RETRIES = 3;

interface Outcome {
  readonly code: number;
  readonly json: Readonly<Record<string, unknown>>;
}

interface ServerWorld {
  readonly dir: string;
  readonly fsOps: FsOps;
  readonly store: Readonly<SqlitePlanStore>;
  readonly url: string;
}

async function tkCli(dir: string, ...args: readonly string[]): Promise<Outcome> {
  const output = await cli(dir, ...args);
  return { code: output.code, json: jsonOf(output.stdout) };
}

async function withServer(body: (world: ServerWorld) => Promise<void>, options: ServerOptions = {}): Promise<void> {
  const fsOps = process.getBuiltinModule("node:fs/promises");
  const dir = await fsOps.mkdtemp(`${HOME}/tkitchen-tk-cli-`);
  const store = roleStore(dir, options);
  const server = await openServer(store);
  try {
    await body({ dir, fsOps, store, url: server.url });
  } finally {
    vi.unstubAllEnvs();
    await server.close();
    store.close();
    await fsOps.rm(dir, { force: true, maxRetries: CLEANUP_RETRIES, recursive: true });
  }
}

function useConnection(url: string, token: string = TOKEN): void {
  vi.stubEnv("TK_PLAN_ID", PLAN);
  vi.stubEnv("TK_RUN_TOKEN", token);
  vi.stubEnv("TK_URL", url);
}

async function writeDraft(dir: string): Promise<string> {
  const { writeFile } = process.getBuiltinModule("node:fs/promises");
  const file = `${dir}/draft.json`;
  const steps = [{ dependsOn: [], key: "alpha", substeps: [], title: "Alpha" }];
  await writeFile(file, JSON.stringify({ body: "Plan body", steps }));
  return file;
}

async function expectAnswers(dir: string): Promise<void> {
  const flags = ["--number", "1", "--answer", "yes", "--on-behalf-of"];
  const stranger = await tkCli(dir, "question", "answer", ...flags, "github:3");
  expect(stranger.code).toBe(EXIT_FAILED);
  const answered = await tkCli(dir, "question", "answer", ...flags, "github:2");
  expect(answered.code).toBe(EXIT_OK);
  const loaded = await tkCli(dir, "plan", "load");
  expect(JSON.stringify(loaded.json)).toContain("github:2");
}

async function expectPlanFlow(dir: string): Promise<void> {
  const saved = await tkCli(dir, "plan", "save", "--base-rev", String(NO_REV), "--file", await writeDraft(dir));
  expect(saved).toStrictEqual({ code: EXIT_OK, json: { kind: "created", ok: true, rev: FIRST_REV } });
  const asked = await tkCli(dir, "question", "add", "--text", "Ship it?", "--option", "yes", "--option", "no");
  expect(asked.code).toBe(EXIT_OK);
  await expectAnswers(dir);
}

it("drives plan, question and work verbs end to end against the loopback server", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  await withServer(async ({ dir, url }) => {
    useConnection(url);
    await expectPlanFlow(dir);
    const finished = await tkCli(dir, "work", "finish", "--concern", "needs a look");
    expect(finished.json).toMatchObject({ concern: "needs a look", ok: true, outcome: "concern" });
    const revoked = await tkCli(dir, "plan", "load");
    expect(revoked).toStrictEqual({ code: EXIT_FAILED, json: { error: "unauthorized", ok: false } });
  });
});

it("reads the connection from flags and exits 1 with a JSON error on a refusal", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  await withServer(async ({ url }) => {
    const flags = ["--url", url, "--token", TOKEN, "--plan-id", PLAN];
    const loaded = await tkCli(HOME, "plan", "load", ...flags);
    const badAnswer = ["--number", "9", "--answer", "yes", "--on-behalf-of", "github:2", ...flags];
    const refused = await tkCli(HOME, "question", "answer", ...badAnswer);
    expect([loaded.code, refused.code, refused.json["ok"]]).toStrictEqual([EXIT_OK, EXIT_FAILED, false]);
  });
});

it("exits 1 with a JSON error when the connection is missing or unreachable", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  vi.stubEnv("TK_URL", "");
  const missing = await tkCli(HOME, "plan", "load");
  useConnection("http://127.0.0.1:1");
  const unreachable = await tkCli(HOME, "plan", "load");
  vi.unstubAllEnvs();
  expect([missing.code, unreachable.code]).toStrictEqual([EXIT_FAILED, EXIT_FAILED]);
  expect([missing.json["ok"], unreachable.json["ok"]]).toStrictEqual([false, false]);
});

it("lets a ProcessCrash from the output escape instead of printing a failure", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  await withServer(async ({ url }) => {
    useConnection(url);
    const crash = new ProcessCrash("output crash");
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => {
      throw crash;
    });
    try {
      await expect(runCli(["plan", "load"])).rejects.toBe(crash);
      expect(write).toHaveBeenCalledTimes(FIRST_REV);
    } finally {
      write.mockRestore();
    }
  });
});

it("exits 2 for an unknown verb or a bad flag", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  const unknown = await tkCli(HOME, "plan", "nothing");
  const badNumber = await tkCli(HOME, "plan", "save", "--base-rev", "x");
  expect([unknown.code, badNumber.code]).toStrictEqual([EXIT_USAGE, EXIT_USAGE]);
});

it("`tkitchen guide planner` prints the planner guide with no token", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  vi.stubEnv("TK_URL", "");
  vi.stubEnv("TK_RUN_TOKEN", "");
  vi.stubEnv("TK_PLAN_ID", "");
  try {
    const output = await cli(HOME, "guide", "planner");
    expect([
      output.code,
      output.stdout.includes("# Planner guide"),
      output.stdout.includes("tkitchen plan checkout"),
    ]).toStrictEqual([EXIT_OK, true, true]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("`tkitchen guide` with a verifier token prints the verifier guide", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  const verifierToken = "cli-verifier-token-0001-secret";
  await withServer(
    async ({ dir, url }) => {
      useConnection(url, verifierToken);
      const output = await cli(dir, "guide");
      expect([
        output.code,
        output.stdout.includes("# Verifier guide"),
        output.stdout.toLowerCase().includes("no brief"),
      ]).toStrictEqual([EXIT_OK, true, true]);
    },
    { role: "verifier", token: verifierToken },
  );
});

const FINDING_ARGS = [
  "step",
  "validate",
  "--rev",
  "1",
  "--finding",
  "blocker:a",
  "--finding",
  "warning:b",
  "--finding",
  "blocker:c",
] as const;

it("repeatable --finding flags reach the body in order", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  const verifierToken = "cli-verifier-findings-secret";
  await withServer(
    async ({ dir, store, url }) => {
      useConnection(url, verifierToken);
      const validated = await tkCli(dir, ...FINDING_ARGS);
      expect(validated.code).toBe(EXIT_OK);
      expect(store.loadState(branded(isPlanId, PLAN))).toMatchObject({
        validations: [
          {
            findings: [
              { level: "blocker", number: FIRST_REV, text: "a" },
              { level: "warning", number: EXIT_USAGE, text: "b" },
              { level: "blocker", number: MAX_RUNS, text: "c" },
            ],
            verdict: "not_ready",
          },
        ],
      });
    },
    { role: "verifier", saveRev: true, token: verifierToken },
  );
});

it(
  "work finish finds the newest .jsonl in TK_SESSION_DIR, reads id, last model_change and last totalTokens, uploads, then finishes",
  { timeout: 60_000 },
  async () => {
    expect.hasAssertions();
    await withServer(async ({ dir, fsOps, store, url }) => {
      useConnection(url);
      vi.stubEnv("TK_SESSION_DIR", await seedTwoSessionFiles(dir, fsOps));
      vi.stubEnv("TK_EXECUTOR", "pi");
      const finished = await tkCli(dir, "work", "finish");
      const uploaded = await readUploadedSession(store, PLAN);
      expect([finished.code, finished.json["outcome"], uploaded.decoded, uploaded.facts]).toStrictEqual([
        EXIT_OK,
        "clean",
        NEWER_SESSION_BODY,
        {
          contextTokens: FINAL_TOKENS,
          executor: "pi",
          model: "anthropic/claude-sonnet-4-5",
          runId: uploaded.runId,
          sessionKey: "sess-newest",
        },
      ]);
    });
  },
);

it("no session file → finishes without upload", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  await withServer(async ({ dir, fsOps, store, url }) => {
    useConnection(url);
    vi.stubEnv("TK_SESSION_DIR", await makeEmptySessionDir(dir, fsOps));
    vi.stubEnv("TK_EXECUTOR", "pi");
    const finished = await tkCli(dir, "work", "finish");
    const uploaded = await readUploadedSession(store, PLAN);
    expect([finished.code, finished.json["outcome"], uploaded.decoded, uploaded.facts]).toStrictEqual([
      EXIT_OK,
      "clean",
      null,
      null,
    ]);
  });
});
