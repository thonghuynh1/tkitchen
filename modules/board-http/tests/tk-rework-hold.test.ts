import { DRAFT, NO_REV, PLAN, approveAndHandOver, grant, stepRun, tk, withTk } from "./tk-fixture.ts";
import { expect, it } from "vitest";
import type { SessionId } from "../../identities/index.ts";
import type { TkWorld } from "./tk-fixture.ts";
import { isSessionId } from "../../identities/index.ts";

const STATUS_OK = 200;
const STATUS_CONFLICT = 409;
const PLANNER = "planner-token-hold-secret";
const IMPLEMENTER = "implementer-token-hold-secret";
const REVIEWER = "reviewer-token-hold-secret";
const REWORKER = "reworker-token-hold-secret";
const AT = "2026-12-08T00:00:00.000Z";
const RIVAL_SESSION = "rivalsession00001";
const STEP_KEY = "alpha";
const PR_URL = "https://example.test/pr/1";

function rival(): SessionId {
  if (!isSessionId(RIVAL_SESSION)) {
    throw new Error("bad session id in test");
  }
  return RIVAL_SESSION;
}

async function runWork(world: TkWorld, token: string, update: Readonly<Record<string, unknown>> | null): Promise<void> {
  await tk(world, { route: "work/start", token });
  if (update !== null) {
    await tk(world, { body: update, route: "step/update", token });
  }
  await tk(world, { route: "work/finish", token });
}

async function changesRequested(world: TkWorld): Promise<void> {
  grant(world, { role: "planner", stepKey: null, tag: "700001", token: PLANNER });
  await tk(world, { body: { baseRev: NO_REV, draft: DRAFT }, route: "plan/save", token: PLANNER });
  await tk(world, { route: "work/finish", token: PLANNER });
  approveAndHandOver(world);
  grant(world, { role: "implementer", stepKey: STEP_KEY, tag: "700002", token: IMPLEMENTER });
  await runWork(world, IMPLEMENTER, { action: "submit_for_review", prUrl: PR_URL });
  grant(world, { role: "reviewer", stepKey: STEP_KEY, tag: "700003", token: REVIEWER });
  await tk(world, { route: "work/start", token: REVIEWER });
  await tk(world, { body: { verdict: "request_changes" }, route: "step/validate", token: REVIEWER });
  await tk(world, { route: "work/finish", token: REVIEWER });
}

it("gives a rework run the hold at work start and lets it rework the step", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    await changesRequested(world);
    expect(stepRun(world, STEP_KEY)).toMatchObject({ session: null, status: "changes_requested" });
    const holder = grant(world, {
      requestedBy: "judge-session-rework04",
      role: "implementer",
      stepKey: STEP_KEY,
      tag: "700004",
      token: REWORKER,
    });
    await tk(world, { route: "work/start", token: REWORKER });
    expect(stepRun(world, STEP_KEY)).toMatchObject({ session: holder, status: "changes_requested" });
    const reworked = await tk(world, { body: { action: "rework" }, route: "step/update", token: REWORKER });
    expect(reworked.status).toBe(STATUS_OK);
    expect(stepRun(world, STEP_KEY)).toMatchObject({ session: holder, status: "in_progress" });
  });
});

it("refuses a rework run while another session already holds the step", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    await changesRequested(world);
    const taken = world.store.stepAct({
      action: { kind: "start" },
      at: AT,
      by: { kind: "agent", sessionId: rival() },
      expectedVersion: stepRun(world, STEP_KEY).version,
      key: STEP_KEY,
      planId: PLAN,
    });
    expect(taken.kind).toBe("done");
    grant(world, {
      requestedBy: "judge-session-rework04",
      role: "implementer",
      stepKey: STEP_KEY,
      tag: "700004",
      token: REWORKER,
    });
    const started = await tk(world, { route: "work/start", token: REWORKER });
    expect(started.status).toBe(STATUS_CONFLICT);
  });
});

it("releases the rework hold when the run finishes without reworking", { timeout: 20_000 }, async () => {
  expect.hasAssertions();
  await withTk(async (world) => {
    await changesRequested(world);
    grant(world, {
      requestedBy: "judge-session-rework04",
      role: "implementer",
      stepKey: STEP_KEY,
      tag: "700004",
      token: REWORKER,
    });
    await runWork(world, REWORKER, null);
    expect(stepRun(world, STEP_KEY)).toMatchObject({ session: null, status: "changes_requested" });
  });
});
