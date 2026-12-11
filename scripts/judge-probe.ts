import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { loadJudgeGuide, PiJudgeRunner } from "../modules/judge/adapters.ts";
import { JudgeGate, buildJudgePrompt, memoryChatPort, mintGrant, validateMoves } from "../modules/judge/index.ts";
import type { JudgeChatEntry } from "../modules/judge/index.ts";
import { ProcessCrash } from "../modules/platform/index.ts";
import { kitchenHome } from "../modules/platform/adapters.ts";

function print(name: string, value: unknown): void {
  console.log(`PROBE ${name} ${JSON.stringify(value)}`);
}

async function main(): Promise<number> {
  const home = kitchenHome();
  const modelId = process.env["TKITCHEN_JUDGE_MODEL"];
  const extensionPaths = (process.env["TKITCHEN_JUDGE_EXTENSIONS"] ?? "")
    .split(delimiter)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const runner = new PiJudgeRunner({ modelId, extensionPaths, kitchenHome: home, env: process.env });
  print("model", { model: modelId ?? null, extensions: extensionPaths, thinkingLevel: "medium" });

  const ready = await runner.check();
  print("check", ready);
  if (!ready.ready) return 1;

  const entries: JudgeChatEntry[] = [
    {
      entryId: "probe-entry-1",
      seq: 1,
      authorLogin: "alice",
      at: "2026-12-03T00:00:00.000Z",
      replyToId: null,
      text: "Release card: the build is green, the changelog draft is written, and only the screenshot for the notes is missing.",
    },
    {
      entryId: "probe-entry-2",
      seq: 2,
      authorLogin: "bob",
      at: "2026-12-03T00:01:00.000Z",
      replyToId: null,
      text: "@waiter give a one-line status for this card.",
    },
    {
      entryId: "probe-entry-3",
      seq: 3,
      authorLogin: "alice",
      at: "2026-12-03T00:02:00.000Z",
      replyToId: null,
      text: "Screenshot is now attached in the draft, so the notes are complete.",
    },
  ];
  const [, pingEntry] = entries;
  const built = buildJudgePrompt({
    guide: loadJudgeGuide(),
    card: "probe-card",
    entries,
    pings: pingEntry === undefined ? [] : [pingEntry],
    owner: "alice",
  });
  const gate = new JudgeGate({
    cards: { isLive: (): boolean => true },
    chat: memoryChatPort((): JudgeChatEntry[] => entries),
    clock: { now: (): Date => new Date() },
    sessionLive: (): boolean => true,
  });
  const grant = mintGrant({
    cardKey: "probe-card",
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    planId: null,
    sessionKey: "probe-fixture",
    spentTokens: built.usedTokens,
  });
  const outcome = await runner.run(
    {
      chatTools: gate.toolsFor(grant),
      sessionId: "probe-fixture",
      cardId: "probe-card",
      mustSummarize: built.mustSummarize,
      prompt: built.prompt,
      pingSeqs: [2],
    },
    { signal: AbortSignal.timeout(240_000) },
  );
  print("run", outcome);
  if (!outcome.ok) return 1;
  const validation = validateMoves(outcome.moves, [2]);
  print("validateMoves", validation);
  let sessionExists = false;
  let inJudgeDir = false;
  if (outcome.sessionFile !== null) {
    sessionExists = existsSync(outcome.sessionFile);
    inJudgeDir = outcome.sessionFile.startsWith(join(home, "sessions", "judge"));
  }
  print("sessionFile", { exists: sessionExists, inJudgeDir, path: outcome.sessionFile });
  return validation.ok && sessionExists && inJudgeDir ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof ProcessCrash) throw error;
  console.error(error);
  process.exitCode = 1;
}
