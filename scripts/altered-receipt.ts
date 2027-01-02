import type { BehavioralControl, ControlOutcome, ControlStatus } from "./altered-eval.ts";
import { countOccurrences, evaluateControlOutcome } from "./altered-eval.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { cleanHeadSha } from "./sim-stamp.ts";
import { computeCodeFingerprint } from "./check-cache.ts";
import path from "node:path";

type AlteredVerdict = "FAIL" | "INCONCLUSIVE" | "PASS";

interface AlteredReceipt {
  readonly codeHash: string;
  readonly controls: readonly ControlOutcome[];
  readonly durationMs: number;
  readonly headSha: string | null;
  readonly passed: number;
  readonly total: number;
  readonly verdict: AlteredVerdict;
}

interface WriteAlteredReceiptInput {
  readonly cwd: string;
  readonly durationMs: number;
  readonly jsonPath: string;
  readonly outcomes: readonly ControlOutcome[];
}

const ZERO = 0;
const ONE = 1;
const JSON_INDENT = 2;
const JSON_PREFIX = "--json=";

function readJsonFlag(args: readonly string[]): string {
  const match = args.find((arg) => arg.startsWith(JSON_PREFIX)) ?? "";
  if (match === "") {
    return "";
  }
  return match.slice(JSON_PREFIX.length);
}

function resolveAlteredVerdict(outcomes: readonly ControlOutcome[]): AlteredVerdict {
  if (outcomes.length === ZERO) {
    return "INCONCLUSIVE";
  }
  if (outcomes.every((item) => item.ok)) {
    return "PASS";
  }
  return "FAIL";
}

function writeAlteredReceipt(input: WriteAlteredReceiptInput): void {
  if (input.jsonPath === "") {
    return;
  }
  const receipt: AlteredReceipt = {
    codeHash: computeCodeFingerprint(input.cwd, { extraCodeFiles: ["GLOSSARY.md"] }).hash,
    controls: input.outcomes,
    durationMs: input.durationMs,
    headSha: cleanHeadSha(input.cwd),
    passed: input.outcomes.filter((item) => item.ok).length,
    total: input.outcomes.length,
    verdict: resolveAlteredVerdict(input.outcomes),
  };
  const resolved = path.resolve(input.cwd, input.jsonPath);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, `${JSON.stringify(receipt, null, JSON_INDENT)}\n`, "utf8");
}

function assertOutcomeStatus(label: string, outcome: ControlOutcome, expected: ControlStatus): void {
  if (outcome.status !== expected) {
    throw new Error(`altered-eval self-test failed: ${label} (got ${outcome.status})`);
  }
}

function assertVerdict(label: string, actual: AlteredVerdict, expected: AlteredVerdict): void {
  if (actual !== expected) {
    throw new Error(`altered-eval self-test failed: ${label} (got ${actual})`);
  }
}

function selfTestControlOutcomes(neg: BehavioralControl): {
  readonly caught: ControlOutcome;
  readonly escaped: ControlOutcome;
} {
  const pos: BehavioralControl = { ...neg, expectFailure: null, name: "demo/pos" };
  const caught = evaluateControlOutcome(neg, { exitCode: ONE, output: "expected_err" }, ZERO);
  const escaped = evaluateControlOutcome(neg, { exitCode: ZERO, output: "ok" }, ZERO);
  assertOutcomeStatus("caught", caught, "caught");
  assertOutcomeStatus("escaped", escaped, "escaped");
  assertOutcomeStatus(
    "wrong_failure",
    evaluateControlOutcome(neg, { exitCode: ONE, output: "SyntaxError" }, ZERO),
    "wrong_failure",
  );
  assertOutcomeStatus(
    "positive pass",
    evaluateControlOutcome(pos, { exitCode: ZERO, output: "ok" }, ZERO),
    "passed_positive",
  );
  assertOutcomeStatus(
    "positive fail",
    evaluateControlOutcome(pos, { exitCode: ONE, output: "boom" }, ZERO),
    "unexpected_failure",
  );
  return { caught, escaped };
}

function selfTestAlteredEval(): void {
  const neg: BehavioralControl = {
    command: ["test"],
    expectFailure: "expected_err",
    file: "modules/demo/lib/demo.ts",
    name: "demo/neg",
    next: "b",
    old: "a",
  };
  const { caught, escaped } = selfTestControlOutcomes(neg);
  assertVerdict("empty inconclusive", resolveAlteredVerdict([]), "INCONCLUSIVE");
  assertVerdict("all ok pass", resolveAlteredVerdict([caught]), "PASS");
  assertVerdict("escaped fail", resolveAlteredVerdict([caught, escaped]), "FAIL");
  if (countOccurrences("xyz", "abc") !== ZERO) {
    throw new Error("altered-eval self-test failed: stale anchor count");
  }
}

export type { AlteredReceipt, AlteredVerdict, WriteAlteredReceiptInput };
export { readJsonFlag, resolveAlteredVerdict, selfTestAlteredEval, writeAlteredReceipt };
