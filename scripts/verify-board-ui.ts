import { BOARD_UI_SPEC } from "./lib/board-ui-spec.ts";
import type { UiProofReport } from "./ui-prop/types.ts";
import path from "node:path";
import { runUiPropertyTest } from "./ui-prop/runner.ts";
import { startDisposableBoard } from "./lib/board-ui-fixture.ts";

const DEFAULT_TIME_MS = 12_000;
const DEFAULT_SEED = 2026;
const DEFAULT_WIDTH = 1360;
const DEFAULT_HEIGHT = 860;
const ARGV_START = 2;
const ZERO = 0;
const ONE = 1;
const EXIT_VIOLATION = 2;

interface ParsedCli {
  readonly outHtml: string;
  readonly screenshotMode: "capture" | "none";
  readonly seed: number;
  readonly stopMode: "all" | "first-violation";
  readonly timeMs: number;
}

function readArgValue(args: readonly string[], flag: string): string | null {
  const idx = args.indexOf(flag);
  if (idx < ZERO) {
    return null;
  }
  return args[idx + ONE] ?? null;
}

function readScreenshotMode(args: readonly string[]): "capture" | "none" {
  if (args.includes("--no-screenshots")) {
    return "none";
  }
  return "capture";
}

function readStopMode(args: readonly string[]): "all" | "first-violation" {
  if (args.includes("--exit-on-violation")) {
    return "first-violation";
  }
  return "all";
}

function parseCli(args: readonly string[]): ParsedCli {
  return {
    outHtml: readArgValue(args, "--out") ?? path.join(".verification-evidence", "ui-prop", "board-proof.html"),
    screenshotMode: readScreenshotMode(args),
    seed: Number(readArgValue(args, "--seed") ?? String(DEFAULT_SEED)),
    stopMode: readStopMode(args),
    timeMs: Number(readArgValue(args, "--time-ms") ?? String(DEFAULT_TIME_MS)),
  };
}

function logOutcome(report: UiProofReport, outHtml: string): void {
  let verdict = "FAIL";
  if (report.violationsCount === ZERO) {
    verdict = "PASS";
  }
  console.log(
    `UI-PROP ${verdict}: ${String(report.totalStates)} states (${String(report.statesPerSec)}/s), ${String(report.violationsCount)} violation(s), viewports=[${report.viewports.join(",")}] -> ${path.resolve(outHtml)}`,
  );
  if (report.violationsCount > ZERO) {
    process.exitCode = EXIT_VIOLATION;
  }
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(ARGV_START));
  const webRoot = path.resolve(import.meta.dirname, "..", "dist", "web");
  const board = await startDisposableBoard(webRoot);
  try {
    const report = await runUiPropertyTest({
      cookies: [{ name: "tkitchen_session", value: board.sessionToken }],
      durationMs: cli.timeMs,
      height: DEFAULT_HEIGHT,
      outHtml: cli.outHtml,
      screenshotMode: cli.screenshotMode,
      seed: cli.seed,
      spec: BOARD_UI_SPEC,
      stopMode: cli.stopMode,
      url: board.url,
      width: DEFAULT_WIDTH,
    });
    logOutcome(report, cli.outHtml);
  } finally {
    await board.close();
  }
}

await main();
