import { expect, it } from "vitest";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import type { DispatcherTrigger } from "../../triggers/index.ts";
import type { JudgeMove } from "../index.ts";
import { isCardId } from "../../cards/index.ts";
import { runFinishedTrigger } from "../../triggers/index.ts";
import { withVisibleNote } from "../index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const TOP_LEVEL = 0;

function ofKind<Id extends string>(raw: string, guard: (value: string) => value is Id): Id {
  if (!guard(raw)) {
    throw new TypeError(`bad id: ${raw}`);
  }
  return raw;
}

function failedPlanner(): DispatcherTrigger {
  return runFinishedTrigger({
    at: AT,
    cardId: ofKind("card-handback-0001", isCardId),
    concern: "scope is unclear",
    machine: "host-a",
    outcome: "concern",
    planId: ofKind("plan-handback-0001", isPlanId),
    role: "planner",
    runId: ofKind("run-handback-00001", isRunId),
    stepKey: null,
    workId: ofKind("work-handback-0001", isWorkId),
  });
}

it("adds one visible note, first, to a plan-only decision on a handback", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const moves: JudgeMove[] = [{ brief: "Retry", kind: "replan", to: 1 }];
  expect(withVisibleNote(moves, [failedPlanner()])).toStrictEqual([
    {
      kind: "reply",
      text: "The planner run raised a concern (scope is unclear). I queued a new plan draft.",
      to: TOP_LEVEL,
    },
    ...moves,
  ]);
});

it("leaves a decision that already speaks, or that answers no handback, untouched", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const spoken: JudgeMove[] = [
    { kind: "reply", text: "On it.", to: TOP_LEVEL },
    { kind: "replan", to: 1 },
  ];
  const quiet: JudgeMove[] = [{ kind: "replan", to: 1 }];
  expect(withVisibleNote(spoken, [failedPlanner()])).toBe(spoken);
  expect(withVisibleNote(quiet, [])).toBe(quiet);
});
