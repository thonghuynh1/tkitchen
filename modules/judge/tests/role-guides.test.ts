import { expect, it } from "vitest";
import { roleGuide } from "../index.ts";

const PLAN_ROLES = ["planner", "verifier", "implementer", "reviewer"] as const;
const REQUIRED_PHRASES = [
  "tkitchen work finish --concern",
  "irreversible or destructive",
  "unrequested security-sensitive",
  "side effects outside the card's repo or branch",
  "broken plan design",
  "gh pr create",
  "az boards",
  "approve",
  "merge",
] as const;

function missingPhrases(role: (typeof PLAN_ROLES)[number]): readonly string[] {
  const text = roleGuide(role).toLowerCase();
  return REQUIRED_PHRASES.filter((phrase) => !text.includes(phrase));
}

it(
  "every worker guide holds the four hard stops and forbids gh pr create, az boards, approve, merge",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    const missing = PLAN_ROLES.map((role) => ({ missing: missingPhrases(role), role }));
    expect(missing).toStrictEqual(PLAN_ROLES.map((role) => ({ missing: [], role })));
  },
);

it("verifier and reviewer guides say they get no brief", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const checks = (["verifier", "reviewer"] as const).map((role) => roleGuide(role).toLowerCase().includes("no brief"));
  expect(checks).toStrictEqual([true, true]);
});
