import { describe, expect, it } from "vitest";
import { PiJudgeRunner } from "../adapters.ts";

describe("PiJudgeRunner readiness without a model", () => {
  it("reports TKITCHEN_JUDGE_MODEL is not set without opening a session", async () => {
    const runner = new PiJudgeRunner({});
    await expect(runner.check()).resolves.toEqual({ ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" });
  });

  it("rejects a model ref without a provider", async () => {
    const runner = new PiJudgeRunner({ TKITCHEN_JUDGE_MODEL: "claude-opus-5-5" });
    await expect(runner.check()).resolves.toEqual({
      ready: false,
      reason: "TKITCHEN_JUDGE_MODEL is not a provider/model ref: claude-opus-5-5",
    });
  });

  it("fails a run closed when the model is not set", async () => {
    const runner = new PiJudgeRunner({});
    const outcome = await runner.run(
      { sessionId: "probe", cardId: "card-1", prompt: "ping", pingSeqs: [1] },
      { signal: new AbortController().signal },
    );
    expect(outcome).toEqual({
      ok: false,
      reason: "error",
      detail: "TKITCHEN_JUDGE_MODEL is not set",
      sessionFile: null,
    });
  });
});
