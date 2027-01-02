import { evaluateNoiseFloor, measureInterleaved, median, percentDelta } from "../index.ts";
import { expect, it } from "vitest";

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const FOUR = 4;
const FIVE = 5;
const TEN = 10;
const TWELVE = 12;
const NEG_THIRTY = -30;
const FORTY = 40;
const NEG_FIVE = -5;

function createStepClock(durations: readonly number[]): () => number {
  let now = ZERO;
  let callIndex = ZERO;
  return () => {
    if (callIndex % TWO === ZERO) {
      callIndex += ONE;
      return now;
    }
    const delta = durations[Math.floor(callIndex / TWO)] ?? ZERO;
    callIndex += ONE;
    now += delta;
    return now;
  };
}

it(
  "classifies interleaved perf deltas as IMPROVED, REGRESSED, or INCONCLUSIVE against the A/A noise floor",
  { timeout: 5000 },
  () => {
    expect.hasAssertions();

    const jittery = evaluateNoiseFloor({
      aaDiffsPct: [TEN, NEG_FIVE, TWELVE],
      abDiffsPct: [NEG_FIVE, FOUR, ZERO],
      minPairs: TWO,
    });
    const faster = evaluateNoiseFloor({
      aaDiffsPct: [TWO, ONE, TWO],
      abDiffsPct: [NEG_THIRTY, NEG_THIRTY, NEG_THIRTY],
      minPairs: TWO,
    });
    const slower = evaluateNoiseFloor({
      aaDiffsPct: [TWO, ONE, TWO],
      abDiffsPct: [FORTY, FORTY, FORTY],
      minPairs: TWO,
    });
    const tooFew = evaluateNoiseFloor({ aaDiffsPct: [ONE], abDiffsPct: [NEG_THIRTY], minPairs: FIVE });
    expect([jittery.verdict, faster.verdict, slower.verdict, tooFew.verdict]).toStrictEqual([
      "INCONCLUSIVE",
      "IMPROVED",
      "REGRESSED",
      "INCONCLUSIVE",
    ]);
    expect([median([]), median([TEN, TWELVE]), percentDelta(ZERO, TEN)]).toStrictEqual([
      ZERO,
      (TEN + TWELVE) / TWO,
      ZERO,
    ]);
  },
);

it("measures interleaved A/A and alternating A/B pairs deterministically", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const sequence: string[] = [];
  const durations = [TEN, TEN, TEN, FIVE, TEN, TEN, FIVE, TEN];
  const report = measureInterleaved({
    baseline: () => {
      sequence.push("A");
    },
    candidate: () => {
      sequence.push("B");
    },
    clock: createStepClock(durations),
    pairs: TWO,
  });
  expect(sequence).toStrictEqual(["A", "A", "A", "B", "A", "A", "B", "A"]);
  expect(report.verdict).toBe("IMPROVED");
});
