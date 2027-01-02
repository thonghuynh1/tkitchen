export type {
  AdapterConformanceInput,
  CapabilityObservation,
  CapabilityStatus,
  DiffViolation,
  DiffViolationKind,
} from "./lib/adapter-diffs.ts";
export { verifyAdapterConformance } from "./lib/adapter-diffs.ts";
export type { BehavioralControl, CliOutput } from "./lib/contract.ts";
export type { DecisionRow, DecisionTable } from "./lib/decision-table.ts";
export { defineDecisionTable } from "./lib/decision-table.ts";
export type {
  InterleavedBenchmarkInput,
  NoiseFloorInput,
  NoiseFloorReport,
  PerfVerdict,
} from "./lib/perf-noise-floor.ts";
export { evaluateNoiseFloor, measureInterleaved, median, percentDelta } from "./lib/perf-noise-floor.ts";
