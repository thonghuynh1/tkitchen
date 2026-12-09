import {
  DRAFT,
  FIRST_REV,
  NO_REV,
  OTHER_PLAN,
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
const REVIEWER_TOKEN = "reviewer-token-0001-secret";
const STEP_KEY = "alpha";
const SAVE_BODY = { baseRev: NO_REV, draft: DRAFT };
const PR_URL = "https://example.test/pr/1";

function grantPlanner(world: TkWorld): void {
  grant(world, { role: "planner", stepKey: null, tag: "planner01", token: PLANNER_TOKEN });
}

function grantImplementer(world: TkWorld): void {
  grant(world, { role: "implementer", stepKey: STEP_KEY, tag: "implement01", token: IMPLEMENTER_TOKEN });
}

async function savePlan(world: TkWorld): Promise<void> {
  const saved = await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
  expect(saved).toStrictEqual({ body: { kind: "created", ok: true, rev: FIRST_REV }, status: STATUS_OK });
}

async function expectTokensRefused(world: TkWorld): Promise<void> {
  const missing = await tk(world, { body: SAVE_BODY, route: "plan/save", token: null });
  const unknown = await tk(world, { body: SAVE_BODY, route: "plan/save", token: "unknown" });
  expect([missing.status, unknown.status]).toStrictEqual([STATUS_UNAUTHORIZED, STATUS_UNAUTHORIZED]);
}

async function expectRevokedRefused(world: TkWorld): Promise<void> {
  const finished = await tk(world, { route: "work/finish", token: PLANNER_TOKEN });
  expect(finished.status).toBe(STATUS_OK);
  const settled = snapshot(world);
  const revoked = await tk(world, { body: SAVE_BODY, route: "plan/save", token: PLANNER_TOKEN });
  expect(revoked.status).toBe(STATUS_UNAUTHORIZED);
  expect(snapshot(world)).toBe(settled);
  expect(world.wakes).toStrictEqual([PLAN]);
}

async function forbiddenStatuses(world: TkWorld): Promise<readonly number[]> {
  const answers = [
    await tk(world, { body: SAVE_BODY, plan: OTHER_PLAN, route: "plan/save", token: PLANNER_TOKEN }),
    await tk(world, { body: SAVE_BODY, route: "plan/save", token: VERIFIER_TOKEN }),
    await tk(world, { body: { action: "start" }, route: "step/update", token: PLANNER_TOKEN }),
    await tk(world, { body: { stepKey: "beta" }, route: "work/start", token: IMPLEMENTER_TOKEN }),
  ];
  return answers.map((answer) => answer.status);
}

async function expectImpersonationRefused(world: TkWorld): Promise<void> {
  const before = snapshot(world);
  const wakes = world.wakes.length;
  const stranger = { answer: RECORDED_ANSWER, number: FIRST_REV, onBehalfOf: "github:3" };
  const invented = { answer: "invented", number: FIRST_REV, onBehalfOf: RECORDED_MEMBER };
  const first = await tk(world, { body: stranger, route: "question/answer", token: PLANNER_TOKEN });
  const second = await tk(world, { body: invented, route: "question/answer", token: PLANNER_TOKEN });
  expect([first.status, second.status]).toStrictEqual([STATUS_FORBIDDEN, STATUS_FORBIDDEN]);
  expect(snapshot(world)).toBe(before);
  expect(world.wakes).toHaveLength(wakes);
}

async function expectQuestions(world: TkWorld): Promise<void> {
  const asked = await tk(world, {
    body: { options: ["yes", "no"], recommended: "yes", text: "Ship it?" },
    route: "question/add",
    token: PLANNER_TOKEN,
  });
  expect(asked.status).toBe(STATUS_OK);
  const anonymous = await tk(world, {
    body: { answer: "yes", number: FIRST_REV },
    route: "question/answer",
    token: PLANNER_TOKEN,
  });
  expect(anonymous.status).toBe(STATUS_BAD_REQUEST);
  await expectImpersonationRefused(world);
  const body = { answer: RECORDED_ANSWER, number: FIRST_REV, onBehalfOf: RECORDED_MEMBER };
  const answered = await tk(world, { body, route: "question/answer", token: PLANNER_TOKEN });
  expect(answered.status).toBe(STATUS_OK);
  const again = await tk(world, { body, route: "question/answer", token: PLANNER_TOKEN });
  expect(again.status).toBe(STATUS_CONFLICT);
}

async function expectLoads(world: TkWorld): Promise<void> {
  const loaded = await tk(world, { method: "GET", route: "plan/load", token: PLANNER_TOKEN });
  const checkout = await tk(world, { method: "GET", route: "plan/checkout", token: PLANNER_TOKEN });
  expect(loaded.body["ok"]).toBe(true);
  expect(JSON.stringify(loaded.body)).toContain("Ship it?");
  expect(JSON.stringify(loaded.body)).toContain(RECORDED_MEMBER);
  expect(checkout.body).toStrictEqual(loaded.body);
}

async function badRequestStatuses(world: TkWorld): Promise<readonly number[]> {
  const malformed = { body: { baseRev: NO_REV, draft: { body: FIRST_REV } }, route: "plan/save", token: PLANNER_TOKEN };
  const raw = await fetch(`${world.server.url}/v1/tk/plans/${PLAN}/plan/save`, {
    body: "{not json",
    headers: { authorization: `Bearer ${PLANNER_TOKEN}` },
    method: "POST",
  });
  const answers = [
    await tk(world, malformed),
    await tk(world, { method: "GET", route: "plan/save", token: PLANNER_TOKEN }),
    await tk(world, { route: "plan/nothing", token: PLANNER_TOKEN }),
  ];
  return [...answers.map((answer) => answer.status), raw.status];
}

async function runImplementer(world: TkWorld): Promise<void> {
  grantImplementer(world);
  const started = await tk(world, { route: "work/start", token: IMPLEMENTER_TOKEN });
  expect(started.body["brief"]).toBe("brief for implementer");
  expect(stepRun(world, STEP_KEY).status).toBe("in_progress");
  const body = { action: "submit_for_review", prUrl: PR_URL };
  const submitted = await tk(world, { body, route: "step/update", token: IMPLEMENTER_TOKEN });
  expect(submitted.status).toBe(STATUS_OK);
  const finished = await tk(world, { body: { concern: "flaky" }, route: "work/finish", token: IMPLEMENTER_TOKEN });
  expect(finished.body).toMatchObject({ concern: "flaky", ok: true, outcome: "concern" });
}

async function runReviewer(world: TkWorld): Promise<void> {
  grant(world, { role: "reviewer", stepKey: STEP_KEY, tag: "reviewer01", token: REVIEWER_TOKEN });
  await tk(world, { route: "work/start", token: REVIEWER_TOKEN });
  expect(stepRun(world, STEP_KEY).status).toBe("in_review");
  const approved = await tk(world, { body: { verdict: "approve" }, route: "step/validate", token: REVIEWER_TOKEN });
  expect(approved.status).toBe(STATUS_OK);
  expect(stepRun(world, STEP_KEY).status).toBe("awaiting_merge");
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
    expect([read.status, write.status]).toStrictEqual([STATUS_NOT_FOUND, STATUS_NOT_FOUND]);
    const page = await read.text();
    expect(page).not.toContain("board page");
  });
});

it("answers 401 and writes nothing for a missing, unknown or revoked token", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    const before = snapshot(world);
    await expectTokensRefused(world);
    expect(snapshot(world)).toBe(before);
    expect(world.wakes).toStrictEqual([]);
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
    expect(statuses).toStrictEqual([STATUS_FORBIDDEN, STATUS_FORBIDDEN, STATUS_FORBIDDEN, STATUS_FORBIDDEN]);
    expect(snapshot(world)).toBe(before);
    expect(world.wakes).toStrictEqual([]);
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
      expect(saved).toStrictEqual({ body: { kind: "created", ok: true, rev: FIRST_REV }, status: STATUS_OK });
      const loaded = await tk(world, { method: "GET", route: "plan/load", token: PLANNER_TOKEN });
      expect(loaded.status).toBe(STATUS_OK);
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
    expect(statuses).toStrictEqual([
      STATUS_BAD_REQUEST,
      STATUS_METHOD_NOT_ALLOWED,
      STATUS_NOT_FOUND,
      STATUS_BAD_REQUEST,
    ]);
    expect(world.wakes).toStrictEqual([]);
  });
});

it("lets a verifier record a plan validation", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    grantPlanner(world);
    await savePlan(world);
    grant(world, { role: "verifier", stepKey: null, tag: "verifier01", token: VERIFIER_TOKEN });
    const body = { concerns: "none", rev: FIRST_REV, verdict: "ready" };
    const answer = await tk(world, { body, route: "step/validate", token: VERIFIER_TOKEN });
    expect(answer.status).toBe(STATUS_OK);
    expect(verdicts(world)).toStrictEqual(["ready"]);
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
    expect(stepRun(world, STEP_KEY).status).toBe("in_progress");
    const wakesBefore = world.wakes.length;
    await tk(world, { route: "work/finish", token: IMPLEMENTER_TOKEN });
    expect(stepRun(world, STEP_KEY)).toMatchObject({ session: null, status: "pending" });
    expect(world.wakes).toHaveLength(wakesBefore + FIRST_REV);
  });
});
