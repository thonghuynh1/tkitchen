import { spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { PiJudgeRunner } from "../../../../../modules/judge/adapters.ts";
import type { JudgeSessionFactory } from "../../../../../modules/judge/adapters.ts";
import { ProcessCrash } from "../../../../../modules/platform/index.ts";

const input = { cardId: "card-1", pingSeqs: [3], prompt: "judge this", sessionId: "s1" };
const moves = [{ kind: "reply", text: "Done.", to: 3 }];
const control = { signal: new AbortController().signal };

// Same sessionFactory seam as modules/judge/tests/pi-judge.test.ts (its fake is private).
const runner = (sessionFactory: JudgeSessionFactory) =>
  new PiJudgeRunner({ kitchenHome: "unused", modelId: "test/model", guide: "fake", sessionFactory });
const session = () => ({
  abort: vi.fn(), activeToolNames: () => ["decide"], contextWindow: 100_000,
  dispose: vi.fn(), failureDetail: () => null, prompt: vi.fn(async (_text: string) => {}),
  sessionFile: "fake.jsonl", tokens: 42, waitForIdle: async () => {},
});

it("A1 ends the session at a valid decide even if a follow-up model turn stalls", async () => {
  const gate = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<string>();
  const fake = session();
  fake.abort.mockImplementation(() => gate.resolve()); // Ending upstream makes the fake idle.
  const running = runner(async ({ decide }) => {
    fake.prompt.mockImplementation(async () => {
      accepted.resolve(decide(moves));
      await gate.promise;
    });
    return fake;
  }).run(input, control);
  try {
    const toolResult = await accepted.promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observed = await Promise.race([
      running,
      new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), 100); }),
    ]).finally(() => clearTimeout(timer));
    console.log("A1", JSON.stringify({ toolResult, observed, prompts: fake.prompt.mock.calls.length,
      abortCalls: fake.abort.mock.calls.length, disposed: fake.dispose.mock.calls.length }));
    expect(toolResult).toBe("Decision recorded.");
    expect(observed).toMatchObject({ ok: true, moves });
  } finally {
    gate.resolve();
    console.log("A1 after manual release", JSON.stringify(await running));
  }
});

it("A2 does not prompt a session opened after abort", async () => {
  const fake = session();
  const opened = Promise.withResolvers<typeof fake>();
  const entered = Promise.withResolvers<void>();
  const abort = new AbortController();
  const running = runner(() => {
    entered.resolve();
    return opened.promise;
  }).run(input, { signal: abort.signal });
  await entered.promise;
  abort.abort();
  opened.resolve(fake);
  const outcome = await running;
  console.log("A2", JSON.stringify({ abortedBeforeOpen: abort.signal.aborted, outcome,
    prompts: fake.prompt.mock.calls, abortCalls: fake.abort.mock.calls.length, disposed: fake.dispose.mock.calls.length }));
  expect(outcome).toMatchObject({ ok: false, reason: "aborted" });
  expect(fake.dispose).toHaveBeenCalledOnce();
  expect(fake.prompt).not.toHaveBeenCalled();
});

it.each(["check/open", "run/open", "run/prompt"])("A4 propagates Pi crash unchanged at %s", async (where) => {
  const crash = new ProcessCrash(where);
  const injected = vi.fn(() => { throw crash; });
  const fake = session();
  fake.prompt.mockImplementation(async () => injected());
  const pi = runner(async () => where === "run/prompt" ? fake : injected());
  const outcome = await (where === "check/open" ? pi.check() : pi.run(input, control)).then(
    (returned) => ({ returned }), (rejected) => ({ rejected }),
  );
  console.log("A4 Pi", JSON.stringify({ where, calls: injected.mock.calls.length, outcome,
    unchanged: "rejected" in outcome && outcome.rejected === crash }));
  expect(injected).toHaveBeenCalledOnce();
  expect("rejected" in outcome ? outcome.rejected : undefined).toBe(crash);
});

it("A4 script entry does not consume the crash", () => {
  // Isolate the script's process.exitCode from the Vitest worker.
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { PiJudgeRunner } from "./modules/judge/adapters.ts";
    import { ProcessCrash } from "./modules/platform/index.ts";
    const crash = new ProcessCrash("script injection");
    let runCalls = 0;
    let loggedSameCrash = false;
    PiJudgeRunner.prototype.check = async () => ({ ready: true, model: "test/model", contextWindow: 100_000 });
    PiJudgeRunner.prototype.run = async () => { runCalls++; throw crash; };
    console.error = (error) => { loggedSameCrash = error === crash; };
    const unchanged = await import("./scripts/judge-probe.ts").then(() => false, (error) => error === crash);
    console.log("INJECTION " + JSON.stringify({ unchanged, runCalls, loggedSameCrash }));
  `], { encoding: "utf8", timeout: 5_000 });
  console.log("A4 script", JSON.stringify({ exitCode: result.status, stdout: result.stdout, stderr: result.stderr }));
  expect(result.error).toBeUndefined();
  const marker = result.stdout.split(/\r?\n/).find((line) => line.startsWith("INJECTION "));
  expect(marker).toBeDefined();
  const outcome = JSON.parse(marker!.slice("INJECTION ".length));
  expect(outcome.runCalls).toBe(1);
  expect(outcome.unchanged).toBe(true);
});
