import type { TestCase } from "./dst.ts";
import { generators as gs } from "@hegeldev/hegel";

const FIRST_POSITION = 1;

function maybeFail(tc: TestCase): boolean {
  return tc.draw(gs.booleans(), "fail");
}

function pickDelayMs(tc: TestCase, max: number): number {
  return tc.draw(gs.integers({ maxValue: max, minValue: 0 }), "delayMs");
}

function pickDeliveryIndex(tc: TestCase, length: number): number {
  return tc.draw(gs.integers({ maxValue: length - FIRST_POSITION, minValue: 0 }), "deliveryIndex");
}

export { maybeFail, pickDelayMs, pickDeliveryIndex };
