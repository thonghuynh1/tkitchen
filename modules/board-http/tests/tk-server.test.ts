import {
  DRAFT,
  FIRST_REV,
  NO_REV,
  PLAN,
  RECORDED_ANSWER,
  RECORDED_MEMBER,
  approveAndHandOver,
  grant,
  snapshot,
  stepRun,
  tk,
  verdicts,
  withBoard,
  withTk,
} from "./tk-fixture.ts";
import {
  EXPECTED_ANSWERED_FINDINGS,
  EXPECTED_OPEN_FINDINGS,
  SECOND_REV,
  badRequestStatuses,
  driveImplementer,
  driveReviewer,
  firstValidationFindings,
  forbiddenStatuses,
  grantImplementer,
  grantPlanner,
  impersonationStatuses,
  loadAndCheckout,
  missingAndUnknownStatuses,
  saveWithFindingAnswers,
  startNextVerifier,
  validateWithTwoFindings,
} from "./tk-findings-helpers.ts";
import { expect, it } from "vitest";
import type { TkWorld } from "./tk-fixture.ts";

const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_UNAUTHORIZED = 401;
const STATUS_FORBIDDEN = 403;
const STATUS_NOT_FOUND = 404;
const STATUS_METHOD_NOT_ALLOWED = 405;
const STATUS_CONFLICT = 409;
const PLANNER_TOKEN = "planner-token-0001-secret";
const VERIFIER_TOKEN = "verifier-token-0001-secret";
const IMPLEMENTER_TOKEN = "implementer-token-0001-secret";
const STEP_KEY = "alpha";
const SAVE_BODY = { baseRev: NO_REV, draft: DRAFT };

async function savePlan(world: TkWorld): Promise<void> {
  const saved = await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
  expect(saved).toStrictEqual({ body: { kind: "created", ok: true, rev: FIRST_REV }, status: STATUS_OK });
}

async function expectRevokedRefused(world: TkWorld): Promise<void> {
  const finished = await tk(world, { route: "work/finish", token: PLANNER_TOKEN });
  expect(finished.status).toBe(STATUS_OK);
  const settled = snapshot(world);
  const revoked = await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
  expect([revoked.status, snapshot(world), world.wakes]).toStrictEqual([STATUS_UNAUTHORIZED, settled, [PLAN]]);
}

async function expectQuestions(world: TkWorld): Promise<void> {
  const asked = await tk(world, {
    body: { options: ["yes", "no"], recommended: "yes", text: "Ship it?" },
    route: "question/add",
    token: PLANNER_TOKEN,
  });
  const anonymous = await tk(world, {
    body: { answer: "yes", number: FIRST_REV },
    route: "question/answer",
    token: PLANNER_TOKEN,
  });
  const before = snapshot(world);
  const wakes = world.wakes.length;
  const imp = await impersonationStatuses(world);
  expect([asked.status, anonymous.status, imp, snapshot(world), world.wakes.length]).toStrictEqual([
    STATUS_OK,
    STATUS_BAD_REQUEST,
    [STATUS_FORBIDDEN, STATUS_FORBIDDEN],
    before,
    wakes,
  ]);
  const body = { answer: RECORDED_ANSWER, number: FIRST_REV, onBehalfOf: RECORDED_MEMBER };
  const answered = await tk(world, { body, route: "question/answer", token: PLANNER_TOKEN });
  const again = await tk(world, { body, route: "question/answer", token: PLANNER_TOKEN });
  expect([answered.status, again.status]).toStrictEqual([STATUS_OK, STATUS_CONFLICT]);
}

const EXPECTED_LOAD_OK = [true, true, true];

async function expectLoads(world: TkWorld): Promise<void> {
  const { checkout, loaded } = await loadAndCheckout(world);
  const text = JSON.stringify(loaded.body);
  expect([loaded.body["ok"], text.includes("Ship it?"), text.includes(RECORDED_MEMBER)]).toStrictEqual(
    EXPECTED_LOAD_OK,
  );
  expect(checkout.body).toStrictEqual(loaded.body);
}

async function runImplementer(world: TkWorld): Promise<void> {
  const { brief, finished, submitted } = await driveImplementer(world);
  expect([brief, submitted.status, finished.body]).toStrictEqual([
    "brief for implementer",
    STATUS_OK,
    expect.objectContaining({ concern: "flaky", ok: true, outcome: "concern" }),
  ]);
}

async function runReviewer(world: TkWorld): Promise<void> {
  const approved = await driveReviewer(world);
  expect([approved.status, stepRun(world, STEP_KEY).status]).toStrictEqual([STATUS_OK, "awaiting_merge"]);
}

it("startTkServer binds to the loopback address on an ephemeral port", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk((world) => {
    expect(world.server.url).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/u);
  });
});

it("startBoardServer serves no /v1/tk route", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withBoard(async (url) => {
    const route = `${url}/v1/tk/plans/${PLAN}/plan/load`;
    const headers = { authorization: `Bearer ${PLANNER_TOKEN}` };
    const read = await fetch(route, { headers });
    const write = await fetch(route, { headers, method: "POST" });
    const page = await read.text();
    expect([read.status, write.status, page.includes("board page")]).toStrictEqual([
      STATUS_NOT_FOUND,
      STATUS_NOT_FOUND,
      false,
    ]);
  });
});

it("answers 401 and writes nothing for a missing, unknown or revoked token", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    const before = snapshot(world);
    const statuses = await missingAndUnknownStatuses(world);
    expect([statuses, snapshot(world), world.wakes]).toStrictEqual([
      [STATUS_UNAUTHORIZED, STATUS_UNAUTHORIZED],
      before,
      [],
    ]);
    await expectRevokedRefused(world);
  });
});

it("answers 403 and writes nothing for another plan, role or step", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    grant(world, { role: "verifier", stepKey: null, tag: "verifier01", token: VERIFIER_TOKEN });
    grantImplementer(world);
    const before = snapshot(world);
    const statuses = await forbiddenStatuses(world);
    expect([statuses, snapshot(world), world.wakes]).toStrictEqual([
      [STATUS_FORBIDDEN, STATUS_FORBIDDEN, STATUS_FORBIDDEN, STATUS_FORBIDDEN],
      before,
      [],
    ]);
  });
});

it("lets the planner save, load, ask and answer on behalf of a member", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    await savePlan(world);
    const stale = await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
    expect(stale).toStrictEqual({
      body: { currentRev: FIRST_REV, error: "conflict", ok: false },
      status: STATUS_CONFLICT,
    });
    await expectQuestions(world);
    await expectLoads(world);
    expect(world.wakes).toStrictEqual([PLAN, PLAN, PLAN]);
  });
});

it("answers once and keeps serving when the write hook fails after the reply", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(
    async (world) => {
      grantPlanner(world);
      const saved = await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
      const loaded = await tk(world, { method: "GET", route: "plan/load", token: PLANNER_TOKEN });
      expect([saved, loaded.status]).toStrictEqual([
        { body: { kind: "created", ok: true, rev: FIRST_REV }, status: STATUS_OK },
        STATUS_OK,
      ]);
    },
    () => {
      throw new Error("write hook failed");
    },
  );
});

it("answers 400, 404 and 405 for malformed requests without waking anything", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    const statuses = await badRequestStatuses(world);
    expect([statuses, world.wakes]).toStrictEqual([
      [STATUS_BAD_REQUEST, STATUS_METHOD_NOT_ALLOWED, STATUS_NOT_FOUND, STATUS_BAD_REQUEST],
      [],
    ]);
  });
});

it("lets a verifier record a plan validation", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    await savePlan(world);
    grant(world, { role: "verifier", stepKey: null, tag: "verifier01", token: VERIFIER_TOKEN });
    const answer = await tk(world, {
      body: { findings: [], rev: FIRST_REV },
      route: "step/validate",
      token: VERIFIER_TOKEN,
    });
    expect([answer.status, verdicts(world)]).toStrictEqual([STATUS_OK, ["ready"]]);
  });
});

it("validate with two findings", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    const answer = await validateWithTwoFindings(world, "verifier02");
    expect([answer.status, verdicts(world), firstValidationFindings(world)]).toStrictEqual([
      STATUS_OK,
      ["not_ready"],
      EXPECTED_OPEN_FINDINGS,
    ]);
  });
});

it("save with --addressed and --ignored", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    await validateWithTwoFindings(world, "verifier03");
    const saved = await saveWithFindingAnswers(world);
    expect([saved, firstValidationFindings(world)]).toStrictEqual([
      { body: { kind: "created", ok: true, rev: SECOND_REV }, status: STATUS_OK },
      EXPECTED_ANSWERED_FINDINGS,
    ]);
  });
});

it("verifier work start lists earlier findings and answers", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    await validateWithTwoFindings(world, "verifier04");
    await saveWithFindingAnswers(world);
    const started = await startNextVerifier(world);
    expect([started.status, started.body["findings"]]).toStrictEqual([STATUS_OK, EXPECTED_ANSWERED_FINDINGS]);
  });
});

it("runs an implementer then a reviewer and revokes each token on finish", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    await savePlan(world);
    approveAndHandOver(world);
    await runImplementer(world);
    const again = await tk(world, { route: "work/finish", token: IMPLEMENTER_TOKEN });
    expect(again.status).toBe(STATUS_UNAUTHORIZED);
    await runReviewer(world);
  });
});

it("releases the step hold when a run finishes before submitting", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    await savePlan(world);
    approveAndHandOver(world);
    grantImplementer(world);
    await tk(world, { route: "work/start", token: IMPLEMENTER_TOKEN });
    const startedStatus = stepRun(world, STEP_KEY).status;
    const wakesBefore = world.wakes.length;
    await tk(world, { route: "work/finish", token: IMPLEMENTER_TOKEN });
    expect([startedStatus, world.wakes.length]).toStrictEqual(["in_progress", wakesBefore + FIRST_REV]);
    expect(stepRun(world, STEP_KEY)).toMatchObject({ session: null, status: "pending" });
  });
});
