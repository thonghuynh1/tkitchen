import { DRAFT, FIRST_REV, NO_REV, RECORDED_ANSWER, RECORDED_MEMBER, grant, tk, withTk } from "./tk-fixture.ts";
import { expect, it } from "vitest";

const STATUS_OK = 200;
const PLANNER_TOKEN = "planner-guide-token-0001";
const VERIFIER_TOKEN = "verifier-guide-token-0001";
const SAVE_BODY = { baseRev: NO_REV, draft: DRAFT };

it("planner work start lists questions with answers", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grant(world, { role: "planner", stepKey: null, tag: "planner01", token: PLANNER_TOKEN });
    await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
    await tk(world, {
      body: { options: ["yes", "no"], text: "Ship it?" },
      route: "question/add",
      token: PLANNER_TOKEN,
    });
    await tk(world, {
      body: { answer: RECORDED_ANSWER, number: FIRST_REV, onBehalfOf: RECORDED_MEMBER },
      route: "question/answer",
      token: PLANNER_TOKEN,
    });
    const started = await tk(world, { route: "work/start", token: PLANNER_TOKEN });
    expect(started.status).toBe(STATUS_OK);
    expect(started.body["questions"]).toStrictEqual([
      expect.objectContaining({
        answer: RECORDED_ANSWER,
        answeredBy: RECORDED_MEMBER,
        number: FIRST_REV,
        text: "Ship it?",
      }),
    ]);
  });
});

it("serves the token role guide on GET /v1/tk/plans/:planId/guide", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grant(world, { role: "verifier", stepKey: null, tag: "verifier01", token: VERIFIER_TOKEN });
    const guide = await tk(world, { method: "GET", route: "guide", token: VERIFIER_TOKEN });
    expect([guide.status, guide.body["role"]]).toStrictEqual([STATUS_OK, "verifier"]);
    expect(String(guide.body["guide"])).toContain("Verifier guide");
  });
});
