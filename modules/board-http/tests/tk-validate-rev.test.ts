import { DRAFT, NO_REV, grant, snapshot, tk, verdicts, withTk } from "./tk-fixture.ts";
import { expect, it } from "vitest";
import type { TkWorld } from "./tk-fixture.ts";

const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_CONFLICT = 409;
const PLANNER_TOKEN = "planner-token-rev-secret";
const VERIFIER_TOKEN = "verifier-token-rev-secret";
const STALE_REV = 1;
const CURRENT_REV = 2;
const FRACTIONAL_REV = 1.5;
const BAD_REVS: readonly Readonly<Record<string, unknown>>[] = [
  {},
  { rev: String(STALE_REV) },
  { rev: FRACTIONAL_REV },
  { rev: STALE_REV },
];

async function planWithTwoRevisions(world: TkWorld): Promise<void> {
  grant(world, { role: "planner", stepKey: null, tag: "plannerrev", token: PLANNER_TOKEN });
  grant(world, { role: "verifier", stepKey: null, tag: "verifierrev", token: VERIFIER_TOKEN });
  await tk(world, { body: { baseRev: NO_REV, draft: DRAFT }, route: "plan/save", token: PLANNER_TOKEN });
  await tk(world, {
    body: { baseRev: STALE_REV, draft: { ...DRAFT, body: "Revision 2" } },
    route: "plan/save",
    token: PLANNER_TOKEN,
  });
}

async function refusedStatuses(
  world: TkWorld,
  findings: readonly { readonly level: "blocker" | "warning"; readonly text: string }[],
): Promise<readonly number[]> {
  const answers = await Promise.all(
    BAD_REVS.map(async (rev) =>
      tk(world, { body: { findings, ...rev }, route: "step/validate", token: VERIFIER_TOKEN }),
    ),
  );
  return answers.map((answer) => answer.status);
}

it(
  "refuses a plan verdict without a well-formed current revision and changes nothing",
  { timeout: 20_000 },
  async () => {
    expect.hasAssertions();
    await withTk(async (world) => {
      await planWithTwoRevisions(world);
      const before = snapshot(world);
      const wakes = world.wakes.length;
      const ready = await refusedStatuses(world, []);
      const notReady = await refusedStatuses(world, [{ level: "blocker", text: "broken" }]);
      const refused = [STATUS_BAD_REQUEST, STATUS_BAD_REQUEST, STATUS_BAD_REQUEST, STATUS_CONFLICT];
      expect([ready, notReady]).toStrictEqual([refused, refused]);
      expect(snapshot(world)).toBe(before);
      expect(world.wakes).toHaveLength(wakes);
    });
  },
);

it("records a plan verdict that names the current revision", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    await planWithTwoRevisions(world);
    const body = { findings: [{ level: "blocker", text: "missing test" }], rev: CURRENT_REV };
    const answer = await tk(world, { body, route: "step/validate", token: VERIFIER_TOKEN });
    expect(answer.status).toBe(STATUS_OK);
    expect(verdicts(world)).toStrictEqual(["not_ready"]);
  });
});
