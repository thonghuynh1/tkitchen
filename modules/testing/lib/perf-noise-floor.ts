type PerfVerdict = "IMPROVED" | "INCONCLUSIVE" | "REGRESSED";

interface NoiseFloorInput {
  readonly aaDiffsPct: readonly number[];
  readonly abDiffsPct: readonly number[];
  readonly minPairs: number;
}

interface NoiseFloorReport {
  readonly deltaPct: number;
  readonly noiseFloorPct: number;
  readonly pairCount: number;
  readonly verdict: PerfVerdict;
}

interface InterleavedBenchmarkInput {
  readonly baseline: () => void;
  readonly candidate: () => void;
  readonly clock: () => number;
  readonly pairs: number;
}

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const HUNDRED = 100;

function average(values: readonly number[]): number {
  let sum = ZERO;
  for (const item of values) {
    sum += item;
  }
  return sum / values.length;
}

function median(values: readonly number[]): number {
  if (values.length === ZERO) {
    return ZERO;
  }
  const sorted = [...values].toSorted((left, right) => left - right);
  const mid = Math.floor(sorted.length / TWO);
  let start = mid - ONE;
  if (sorted.length % TWO === ONE) {
    start = mid;
  }
  return average(sorted.slice(start, mid + ONE));
}

function percentDelta(baselineMs: number, candidateMs: number): number {
  if (baselineMs <= ZERO) {
    return ZERO;
  }
  return ((candidateMs - baselineMs) / baselineMs) * HUNDRED;
}

function classifyDelta(deltaPct: number, noiseFloorPct: number): PerfVerdict {
  if (Math.abs(deltaPct) <= noiseFloorPct) {
    return "INCONCLUSIVE";
  }
  if (deltaPct < ZERO) {
    return "IMPROVED";
  }
  return "REGRESSED";
}

function evaluateNoiseFloor(input: NoiseFloorInput): NoiseFloorReport {
  const noiseFloorPct = median(input.aaDiffsPct.map((sample) => Math.abs(sample)));
  const deltaPct = median(input.abDiffsPct);
  const pairCount = Math.min(input.aaDiffsPct.length, input.abDiffsPct.length);
  if (pairCount < input.minPairs) {
    return { deltaPct, noiseFloorPct, pairCount, verdict: "INCONCLUSIVE" };
  }
  return { deltaPct, noiseFloorPct, pairCount, verdict: classifyDelta(deltaPct, noiseFloorPct) };
}

function timeOnce(fn: () => void, clock: () => number): number {
  const started = clock();
  fn();
  return clock() - started;
}

function measureAbPair(index: number, input: InterleavedBenchmarkInput): number {
  if (index % TWO === ZERO) {
    const baseMs = timeOnce(input.baseline, input.clock);
    const candMs = timeOnce(input.candidate, input.clock);
    return percentDelta(baseMs, candMs);
  }
  const candMs = timeOnce(input.candidate, input.clock);
  const baseMs = timeOnce(input.baseline, input.clock);
  return percentDelta(baseMs, candMs);
}

function measureInterleaved(input: InterleavedBenchmarkInput): NoiseFloorReport {
  const aaDiffsPct: number[] = [];
  const abDiffsPct: number[] = [];
  for (let index = ZERO; index < input.pairs; index += ONE) {
    const firstBase = timeOnce(input.baseline, input.clock);
    const secondBase = timeOnce(input.baseline, input.clock);
    aaDiffsPct.push(percentDelta(firstBase, secondBase));
    abDiffsPct.push(measureAbPair(index, input));
  }
  return evaluateNoiseFloor({ aaDiffsPct, abDiffsPct, minPairs: input.pairs });
}

export type { InterleavedBenchmarkInput, NoiseFloorInput, NoiseFloorReport, PerfVerdict };
export { evaluateNoiseFloor, measureInterleaved, median, percentDelta };
