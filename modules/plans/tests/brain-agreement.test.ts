import { expect, it } from "vitest";
import { FIXTURE } from "./brain-agreement-model.ts";
import { ZERO } from "./brain-agreement-actors.ts";
import { auditAgreement } from "./brain-agreement-audit.ts";

const MIN_VARIED_STATES = 100;
const MODEL_STATE_COUNT = 7703;

it("has a generated fixture with varied states", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(FIXTURE.length).toBeGreaterThan(MIN_VARIED_STATES);
  expect(FIXTURE).toHaveLength(MODEL_STATE_COUNT);
  expect(new Set(FIXTURE.map((state) => state.status))).toStrictEqual(
    new Set(["approved", "draft", "pending_approval"]),
  );
  expect(FIXTURE.some((state) => state.handedOverRev !== null)).toBe(true);
  expect(FIXTURE.some((state) => state.question === "open")).toBe(true);
});

it(
  "every to-do action is legal for its taker, acts match isLegal, and work moves match checkMoves",
  { timeout: 180_000 },
  () => {
    expect.hasAssertions();
    const { acceptedVerdicts, failures } = auditAgreement();
    expect(failures).toStrictEqual([]);
    expect(acceptedVerdicts, "no state accepted a review verdict from its reviewer").toBeGreaterThan(ZERO);
  },
);
