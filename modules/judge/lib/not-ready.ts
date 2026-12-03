import type { JudgeOutcome, JudgeReadiness, JudgeRunner } from "./contract.ts";

export class NotReadyJudgeRunner implements JudgeRunner {
  private readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  check(): Promise<JudgeReadiness> {
    return Promise.resolve({ ready: false, reason: this.reason });
  }

  run(): Promise<JudgeOutcome> {
    return Promise.resolve({ ok: false, reason: "error", detail: this.reason, sessionFile: null });
  }
}
