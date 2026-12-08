import type { PlanId, RunId, WorkId } from "../../plans/index.ts";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import type { CardId } from "../../cards/index.ts";
import { isCardId } from "../../cards/index.ts";

const AT = "2026-12-09T00:00:00.000Z";
const NONE = 0;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const TIMEOUT_MS = 10_000;

function planOf(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function workOf(value: string): WorkId {
  if (!isWorkId(value)) {
    throw new Error("bad work id in test");
  }
  return value;
}

function runOf(value: string): RunId {
  if (!isRunId(value)) {
    throw new Error("bad run id in test");
  }
  return value;
}

function cardOf(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

const PLAN = planOf("plan-dispatcher-1");
const CARD = cardOf("card-dispatcher-1");

export { AT, CARD, NONE, ONE, PLAN, THREE, TIMEOUT_MS, TWO, cardOf, planOf, runOf, workOf };
