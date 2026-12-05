import { expect, vi } from "vitest";
import type { JudgeSessionLike } from "../adapters.ts";
import { PiJudgeRunner } from "../adapters.ts";

const CONTEXT_WINDOW = 100_000;
const PING_SEQ = 3;
const input = { cardId: "card-1", pingSeqs: [PING_SEQ], prompt: "judge this", sessionId: "s1" };

function lateSession(record: (entry: string) => void): JudgeSessionLike {
  return {
    abort: (): void => {
      record("abort");
    },
    activeToolNames: (): string[] => ["decide"],
    contextWindow: CONTEXT_WINDOW,
    dispose: (): void => {
      record("dispose");
    },
    failureDetail: (): null => null,
    prompt: async (text: string): Promise<void> => {
      record(`prompt ${text}`);
      await Promise.resolve();
    },
    sessionFile: null,
    tokens: null,
    waitForIdle: async (): Promise<void> => {
      await Promise.resolve();
    },
  };
}

function runnerOpening(late: Promise<JudgeSessionLike>): PiJudgeRunner {
  return new PiJudgeRunner({ kitchenHome: "fake-home", modelId: "test/model", sessionFactory: async () => late });
}

async function verifyAbortWhileOpening(): Promise<void> {
  const late = Promise.withResolvers<JudgeSessionLike>();
  const abort = new AbortController();
  const log: string[] = [];
  const running = runnerOpening(late.promise).run(input, { signal: abort.signal });
  await Promise.resolve();
  abort.abort();
  await expect(running).resolves.toStrictEqual({
    detail: "aborted by the caller",
    ok: false,
    reason: "aborted",
    sessionFile: null,
  });
  expect(log).toStrictEqual([]);
  late.resolve(
    lateSession((entry): void => {
      log.push(entry);
    }),
  );
  await vi.waitFor(() => {
    expect(log).toStrictEqual(["dispose"]);
  });
}

export { verifyAbortWhileOpening };
