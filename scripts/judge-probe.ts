import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiJudgeRunner } from "../modules/judge/adapters.ts";
import type { JudgeProbeSignal } from "../modules/judge/adapters.ts";
import { kitchenHome } from "../modules/platform/adapters.ts";

type Timing = { firstTextMs?: number; decideMs?: number; settledMs?: number; activeTools?: string[] };

const timings = new Map<string, Timing>();
const waiters: Array<{ label: string; kind: JudgeProbeSignal["kind"]; resolve: () => void }> = [];

function observe(signal: JudgeProbeSignal): void {
  let timing = timings.get(signal.sessionId);
  if (timing === undefined) {
    timing = {};
    timings.set(signal.sessionId, timing);
  }
  if (signal.kind === "first-text" && timing.firstTextMs === undefined) timing.firstTextMs = Math.round(signal.atMs);
  if (signal.kind === "decide" && timing.decideMs === undefined) timing.decideMs = Math.round(signal.atMs);
  if (signal.kind === "settled") timing.settledMs = Math.round(signal.atMs);
  if (signal.kind === "active-tools" && signal.tools !== undefined) timing.activeTools = signal.tools;
  for (let i = waiters.length - 1; i >= 0; i--) {
    const waiter = waiters[i];
    if (waiter !== undefined && waiter.label === signal.sessionId && waiter.kind === signal.kind) {
      waiters.splice(i, 1);
      waiter.resolve();
    }
  }
}

function waitForSignal(label: string, kind: JudgeProbeSignal["kind"], timeoutMs: number): Promise<boolean> {
  const timing = timings.get(label);
  if (timing !== undefined) {
    if (kind === "first-text" && timing.firstTextMs !== undefined) return Promise.resolve(true);
    if (kind === "decide" && timing.decideMs !== undefined) return Promise.resolve(true);
    if (kind === "active-tools" && timing.activeTools !== undefined) return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    waiters.push({
      label,
      kind,
      resolve: () => {
        clearTimeout(timer);
        resolve(true);
      },
    });
  });
}

function print(name: string, value: unknown): void {
  console.log(`PROBE ${name} ${JSON.stringify(value)}`);
}

function sessionFiles(home: string): string[] {
  const dir = join(home, "sessions", "judge");
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const child of readdirSync(path)) out.push(`${entry.name}/${child}:${statSync(join(path, child)).size}`);
    } else out.push(`${entry.name}:${statSync(path).size}`);
  }
  return out.sort();
}

function chatPrompt(entries: Array<{ seq: number; author: string; text: string }>, pingSeqs: number[]): string {
  const lines = entries.map((entry) => `#${entry.seq} ${entry.author}: ${entry.text}`);
  return [
    "Chat on one waiter-board card:",
    ...lines,
    "",
    `Ping sequences to answer: ${pingSeqs.join(", ")}.`,
    "Call decide exactly once: reply to each ping with a short, concrete answer based only on this chat, or escalate if the chat cannot answer it. Do not call any other tool.",
  ].join("\n");
}

function bridgeEvidence(logPath: string, offset: number): Record<string, unknown> {
  const segment = readFileSync(logPath, "utf8").slice(offset);
  const fresh = segment.split(/\r?\n/).filter((line) => line.includes("provider: fresh query"));
  const cliDebug = segment.split(/\r?\n/).filter((line) => line.includes("cli-debug: provider"));
  const lastCli = cliDebug.at(-1);
  const arrow = lastCli?.indexOf("→");
  const cliLogPath =
    lastCli !== undefined && arrow !== undefined && arrow >= 0 ? lastCli.slice(arrow + 1).trim() : undefined;
  let bridgeSideTools: string[] | undefined;
  let settingFilesWatched: string[] = [];
  if (cliLogPath !== undefined && existsSync(cliLogPath)) {
    const cliLog = readFileSync(cliLogPath, "utf8");
    bridgeSideTools = [
      ...new Set([...cliLog.matchAll(/Calling MCP tool: ([A-Za-z0-9_-]+)/g)].map((match) => match[1] ?? "")),
    ];
    settingFilesWatched = cliLog
      .split(/\r?\n/)
      .filter((line) => line.includes("Watching for changes in setting files"))
      .map((line) => line.slice(line.indexOf("Watching for changes in setting files")).slice(0, 160));
  }
  const toolsServed = fresh.at(-1)?.match(/tools=(\d+)/)?.[1];
  return {
    bridgeLog: logPath,
    freshQueryLines: fresh.slice(-3),
    toolsServedToBridge: toolsServed !== undefined ? Number(toolsServed) : null,
    bridgeSideTools: bridgeSideTools ?? null,
    cliLogPath: cliLogPath ?? null,
    settingFilesWatched,
  };
}

async function main(): Promise<void> {
  const home = kitchenHome();
  mkdirSync(join(home, "sessions", "judge"), { recursive: true });
  const bridgeLog = process.env["CLAUDE_BRIDGE_DEBUG_PATH"] ?? join(home, "judge-probe-bridge.log");
  process.env["CLAUDE_BRIDGE_DEBUG"] = "1";
  process.env["CLAUDE_BRIDGE_DEBUG_PATH"] = bridgeLog;
  if (!existsSync(bridgeLog)) writeFileSync(bridgeLog, "");
  const bridgeOffset = statSync(bridgeLog).size;

  const runner = new PiJudgeRunner(process.env, observe);
  print("model-env", {
    model: process.env["TKITCHEN_JUDGE_MODEL"] ?? null,
    extensions: process.env["TKITCHEN_JUDGE_EXTENSIONS"] ?? null,
  });

  const beforeCheck = sessionFiles(home);
  const ready = await runner.check();
  print("check-ready", ready);
  const afterReadyCheck = sessionFiles(home);

  const provider = (process.env["TKITCHEN_JUDGE_MODEL"] ?? "").split("/")[0] ?? "";
  const suffix = /^claude-bridge-(\d+)$/.exec(provider);
  const profileIndex = provider === "claude-bridge" ? 1 : suffix !== null ? Number(suffix[1]) : undefined;
  let absent: unknown = "not-run";
  if (profileIndex !== undefined) {
    const emptyProfile = join(tmpdir(), `tkitchen-judge-probe-empty-${profileIndex}`);
    mkdirSync(emptyProfile, { recursive: true });
    const key = `CLAUDE_PROFILE_${profileIndex}_DIR`;
    const previous = process.env[key];
    process.env[key] = emptyProfile;
    try {
      absent = await runner.check();
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
  print("check-login-absent", absent);

  const savedModel = process.env["TKITCHEN_JUDGE_MODEL"];
  delete process.env["TKITCHEN_JUDGE_MODEL"];
  const unset = await runner.check();
  if (savedModel !== undefined) process.env["TKITCHEN_JUDGE_MODEL"] = savedModel;
  print("check-model-unset", unset);
  print("check-writes-no-session", {
    before: beforeCheck,
    after: sessionFiles(home),
    unchangedDuringReadyCheck: JSON.stringify(beforeCheck) === JSON.stringify(afterReadyCheck),
  });

  const smallEntries = [
    {
      seq: 1,
      author: "alice",
      text: "Release card: the build is green, the changelog draft is written, and only the screenshot for the notes is missing.",
    },
    { seq: 2, author: "bob", text: "@waiter give a one-line status for this card." },
    { seq: 3, author: "alice", text: "Screenshot is now attached in the draft, so the notes are complete." },
  ];
  const smallStart = Date.now();
  const small = await runner.run(
    { sessionId: "probe-small", cardId: "probe-card", prompt: chatPrompt(smallEntries, [2]), pingSeqs: [2] },
    { signal: AbortSignal.timeout(240_000) },
  );
  print("run-small", { ...small, wallMs: Date.now() - smallStart, timing: timings.get("probe-small") ?? null });
  print("bridge-after-small", bridgeEvidence(bridgeLog, bridgeOffset));

  const paragraph =
    "Status note: the migration rehearsal finished without errors, the rollback script was tested twice, " +
    "the dashboard numbers match the export, two reviewers approved the checklist, and the remaining work is scheduling the maintenance window. ";
  const longEntries: Array<{ seq: number; author: string; text: string }> = [];
  let chars = 0;
  let seq = 1;
  while (chars < 172_000) {
    const text = paragraph.repeat(6) + `Entry ${seq} ends with marker ${seq}.`;
    longEntries.push({ seq, author: seq % 2 === 0 ? "bob" : "alice", text });
    chars += text.length;
    seq++;
  }
  longEntries.push({ seq, author: "bob", text: "@waiter summarise the overall status in one line." });
  const longSeq = seq;
  const longStart = Date.now();
  const large = await runner.run(
    { sessionId: "probe-large", cardId: "probe-card", prompt: chatPrompt(longEntries, [longSeq]), pingSeqs: [longSeq] },
    { signal: AbortSignal.timeout(240_000) },
  );
  print("run-large", {
    ...large,
    wallMs: Date.now() - longStart,
    promptChars: longEntries.reduce((sum, entry) => sum + entry.text.length, 0),
    timing: timings.get("probe-large") ?? null,
  });

  const overlapA = new AbortController();
  const aPromise = runner.run(
    {
      sessionId: "probe-overlap-a",
      cardId: "probe-card",
      prompt: chatPrompt(longEntries, [longSeq]),
      pingSeqs: [longSeq],
    },
    { signal: overlapA.signal },
  );
  await waitForSignal("probe-overlap-a", "active-tools", 60_000);
  const bPromise = runner.run(
    { sessionId: "probe-overlap-b", cardId: "probe-card", prompt: chatPrompt(smallEntries, [2]), pingSeqs: [2] },
    { signal: AbortSignal.timeout(240_000) },
  );
  await waitForSignal("probe-overlap-b", "active-tools", 60_000);
  overlapA.abort();
  const [aResult, bResult] = await Promise.allSettled([aPromise, bPromise]);
  print("overlap", {
    a: aResult.status === "fulfilled" ? aResult.value : { error: String(aResult.reason) },
    b: bResult.status === "fulfilled" ? bResult.value : { error: String(bResult.reason) },
    aTiming: timings.get("probe-overlap-a") ?? null,
    bTiming: timings.get("probe-overlap-b") ?? null,
  });
  print("bridge-final", bridgeEvidence(bridgeLog, bridgeOffset));
  print("session-files", sessionFiles(home));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
