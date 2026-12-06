import type { TestCase } from "./dst.ts";
import { generators as gs } from "@hegeldev/hegel";

type FaultKind = "delay" | "duplicate" | "drop" | "writeError" | "crash";

interface SwarmFaultProfile {
  readonly enabledFaults: ReadonlySet<FaultKind>;
  readonly faultRate: number;
}

const FIRST_POSITION = 1;
const MIN_PROBABILITY = 0;
const MAX_PROBABILITY = 1;
const RATE_LOW = 0.05;
const RATE_MEDIUM = 0.15;
const RATE_HIGH = 0.3;
const RATE_HEAVY = 0.5;
const ALL_FAULTS: readonly FaultKind[] = ["delay", "duplicate", "drop", "writeError", "crash"];
const SWARM_RATES: readonly number[] = [RATE_LOW, RATE_MEDIUM, RATE_HIGH, RATE_HEAVY];

function maybeFail(tc: TestCase): boolean {
  return tc.draw(gs.booleans(), "fail");
}

function pickDelayMs(tc: TestCase, max: number): number {
  return tc.draw(gs.integers({ maxValue: max, minValue: 0 }), "delayMs");
}

function pickDeliveryIndex(tc: TestCase, length: number): number {
  return tc.draw(gs.integers({ maxValue: length - FIRST_POSITION, minValue: 0 }), "deliveryIndex");
}

function drawSwarmProfile(tc: TestCase, kinds: readonly FaultKind[] = ALL_FAULTS): SwarmFaultProfile {
  const enabled = kinds.filter((kind) => tc.draw(gs.booleans(), `swarm:${kind}`));
  const faultRate = tc.draw(gs.sampledFrom(SWARM_RATES), "swarm:rate");
  return { enabledFaults: new Set(enabled), faultRate };
}

function faultActive(tc: TestCase, profile: SwarmFaultProfile, kind: FaultKind): boolean {
  if (!profile.enabledFaults.has(kind)) {
    return false;
  }
  const roll = tc.draw(gs.floats({ maxValue: MAX_PROBABILITY, minValue: MIN_PROBABILITY }), `fault:${kind}`);
  return roll < profile.faultRate;
}

export type { FaultKind, SwarmFaultProfile };
export { drawSwarmProfile, faultActive, maybeFail, pickDelayMs, pickDeliveryIndex };
