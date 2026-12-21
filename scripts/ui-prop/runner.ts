import type {
  CdpSession,
  UiAction,
  UiCookie,
  UiProofReport,
  UiPropRunOptions,
  UiSnapshot,
  UiStepRecord,
} from "./types.ts";
import { DISCOVER_SCRIPT, parseDiscovery } from "./discover.ts";
import { createRng, performUiAction } from "./explore.ts";
import type { PropEvaluator } from "./report.ts";
import type { ViewportControl } from "./explore.ts";
import { createCdpSession } from "./cdp-session.ts";
import { createPropEvaluator } from "./report.ts";
import { launchManagedBrowser } from "./browser-find.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { writeProofArtifacts } from "./html-report.ts";

const ZERO = 0;
const ONE = 1;
const INITIAL_SETTLE_MS = 550;
const SHOT_EVERY_N = 4;
const ALWAYS_SHOT_LIMIT = 40;
const JPEG_QUALITY = 65;
const MS_PER_SEC = 1000;
const ONE_DECIMAL = 1;
const MAX_STEPS = 5000;

function isSnapshot(value: unknown): value is UiSnapshot {
  return typeof value === "object" && value !== null;
}

function toSnapshot(value: unknown): UiSnapshot {
  if (isSnapshot(value)) {
    return value;
  }
  return {};
}

async function initializePage(
  cdp: CdpSession,
  options: {
    readonly cookies: readonly UiCookie[];
    readonly height: number;
    readonly url: string;
    readonly width: number;
  },
): Promise<void> {
  await Promise.all([
    cdp.send("Page.enable"),
    cdp.send("Runtime.enable"),
    cdp.send("Network.enable"),
    cdp.send("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: ONE,
      height: options.height,
      mobile: false,
      width: options.width,
    }),
  ]);
  await Promise.all(
    options.cookies.map(async (cookie) => {
      await cdp.send("Network.setCookie", { name: cookie.name, url: options.url, value: cookie.value });
    }),
  );
  await cdp.send("Page.navigate", { url: options.url });
  await sleep(INITIAL_SETTLE_MS);
}

function shouldTakeShot(mode: "capture" | "none", index: number, hasViolations: boolean): boolean {
  if (mode !== "capture") {
    return false;
  }
  return hasViolations || index === ZERO || index % SHOT_EVERY_N === ZERO || index < ALWAYS_SHOT_LIMIT;
}

async function captureOptionalShot(params: {
  readonly cdp: CdpSession;
  readonly hasViolations: boolean;
  readonly index: number;
  readonly mode: "capture" | "none";
}): Promise<string | null> {
  if (!shouldTakeShot(params.mode, params.index, params.hasViolations)) {
    return null;
  }
  const shot = await params.cdp.send("Page.captureScreenshot", { format: "jpeg", quality: JPEG_QUALITY });
  const { data } = shot;
  if (typeof data === "string") {
    return data;
  }
  return null;
}

interface RunnerState {
  readonly cdp: CdpSession;
  readonly evaluator: PropEvaluator;
  readonly getWidth: () => number;
  readonly options: UiPropRunOptions;
  readonly pushStep: (step: UiStepRecord) => void;
  readonly rand: () => number;
  readonly startedAt: number;
  readonly viewport: ViewportControl;
}

async function pickStepAction(runner: RunnerState, index: number): Promise<UiAction> {
  if (index === ZERO) {
    return { label: "Initial load", type: "Initial" };
  }
  const discovered = parseDiscovery(await runner.cdp.evalJson(DISCOVER_SCRIPT));
  return performUiAction({
    cdp: runner.cdp,
    discovered,
    rand: runner.rand,
    spec: runner.options.spec,
    viewport: runner.viewport,
  });
}

async function runSingleStep(runner: RunnerState, index: number): Promise<boolean> {
  const action = await pickStepAction(runner, index);
  const elapsedMs = Date.now() - runner.startedAt;
  const snap = toSnapshot(await runner.cdp.evalJson(runner.options.spec.extractScript));
  const violations = runner.evaluator.evaluate({ elapsedMs, errors: runner.cdp.drainErrors(), snap });
  const screenshot = await captureOptionalShot({
    cdp: runner.cdp,
    hasViolations: violations.length > ZERO,
    index,
    mode: runner.options.screenshotMode,
  });
  runner.pushStep({
    action,
    elapsedMs,
    index,
    screenshot,
    snap,
    viewport: `${String(runner.getWidth())}x${String(runner.options.height)}`,
    violations,
  });
  return !(runner.options.stopMode === "first-violation" && violations.length > ZERO);
}

async function runExplorationLoop(runner: RunnerState, index: number): Promise<void> {
  if (index >= MAX_STEPS || Date.now() - runner.startedAt >= runner.options.durationMs) {
    return;
  }
  const shouldContinue = await runSingleStep(runner, index);
  if (shouldContinue) {
    await runExplorationLoop(runner, index + ONE);
  }
}

async function executeRun(cdp: CdpSession, browserBin: string, options: UiPropRunOptions): Promise<UiProofReport> {
  const startedAt = Date.now();
  let currentWidth = options.width;
  const viewports = new Set([`${String(options.width)}x${String(options.height)}`]);
  const steps: UiStepRecord[] = [];
  let violationsCount = ZERO;
  const evaluator = createPropEvaluator(options.spec.properties);
  const runner: RunnerState = {
    cdp,
    evaluator,
    getWidth: (): number => currentWidth,
    options,
    pushStep: (step): void => {
      violationsCount += step.violations.length;
      steps.push(step);
    },
    rand: createRng(options.seed),
    startedAt,
    viewport: {
      baseHeight: options.height,
      baseWidth: options.width,
      recordViewport: (width): void => {
        currentWidth = width;
        viewports.add(`${String(width)}x${String(options.height)}`);
      },
    },
  };
  await runExplorationLoop(runner, ZERO);
  const elapsedMs = Math.max(ONE, Date.now() - startedAt);
  return {
    browser: browserBin,
    elapsedMs,
    platform: `${process.platform}-${process.arch}`,
    properties: evaluator.snapshotStats(),
    seed: options.seed,
    statesPerSec: Number(((steps.length * MS_PER_SEC) / elapsedMs).toFixed(ONE_DECIMAL)),
    steps,
    totalStates: steps.length,
    url: options.url,
    viewports: [...viewports],
    violationsCount,
  };
}

async function runUiPropertyTest(options: UiPropRunOptions): Promise<UiProofReport> {
  const managed = await launchManagedBrowser(options.width, options.height);
  const cdp = await createCdpSession(managed.wsUrl);
  try {
    await initializePage(cdp, options);
    const report = await executeRun(cdp, managed.bin, options);
    writeProofArtifacts(report, options.outHtml);
    return report;
  } finally {
    cdp.close();
    await managed.close();
  }
}

export { runUiPropertyTest };
