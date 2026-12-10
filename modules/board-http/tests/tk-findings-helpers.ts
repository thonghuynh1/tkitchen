import {
  DRAFT,
  FIRST_REV,
  NO_REV,
  OTHER_PLAN,
  PLAN,
  RECORDED_ANSWER,
  RECORDED_MEMBER,
  grant,
  tk,
} from "./tk-fixture.ts";
import type { TkAnswer, TkWorld } from "./tk-fixture.ts";
import type { PlanFinding } from "../../plans/index.ts";

const SECOND_REV = 2;
const PLANNER_TOKEN = "planner-token-0001-secret";
const VERIFIER_TOKEN = "verifier-token-0001-secret";
const NEXT_VERIFIER_TOKEN = "verifier-token-0002-secret";

const TWO_FINDINGS = [
  { level: "blocker", text: "missing migration" },
  { level: "warning", text: "tight coupling" },
] as const;

const EXPECTED_OPEN_FINDINGS: readonly PlanFinding[] = [
  {
    addressedRev: null,
    ignoredReason: null,
    level: "blocker",
    number: FIRST_REV,
    rev: FIRST_REV,
    text: "missing migration",
  },
  {
    addressedRev: null,
    ignoredReason: null,
    level: "warning",
    number: SECOND_REV,
    rev: FIRST_REV,
    text: "tight coupling",
  },
];

const EXPECTED_ANSWERED_FINDINGS: readonly PlanFinding[] = [
  {
    addressedRev: SECOND_REV,
    ignoredReason: null,
    level: "blocker",
    number: FIRST_REV,
    rev: FIRST_REV,
    text: "missing migration",
  },
  {
    addressedRev: null,
    ignoredReason: "intentional boundary",
    level: "warning",
    number: SECOND_REV,
    rev: FIRST_REV,
    text: "tight coupling",
  },
];

async function validateWithTwoFindings(world: TkWorld, tag: string): Promise<TkAnswer> {
  grant(world, { role: "planner", stepKey: null, tag: `planner-${tag}`, token: PLANNER_TOKEN });
  await tk(world, { body: { baseRev: NO_REV, draft: DRAFT }, route: "plan/save", token: PLANNER_TOKEN });
  grant(world, { role: "verifier", stepKey: null, tag, token: VERIFIER_TOKEN });
  await tk(world, { route: "work/start", token: VERIFIER_TOKEN });
  return tk(world, { body: { findings: TWO_FINDINGS, rev: FIRST_REV }, route: "step/validate", token: VERIFIER_TOKEN });
}

async function saveWithFindingAnswers(world: TkWorld): Promise<TkAnswer> {
  return tk(world, {
    body: {
      answers: [
        { addressed: true, number: FIRST_REV, rev: FIRST_REV },
        { ignoredReason: "intentional boundary", number: SECOND_REV, rev: FIRST_REV },
      ],
      baseRev: FIRST_REV,
      draft: { ...DRAFT, body: "Revised body" },
    },
    route: "plan/save",
    token: PLANNER_TOKEN,
  });
}

async function startNextVerifier(world: TkWorld): Promise<TkAnswer> {
  await tk(world, { route: "work/finish", token: VERIFIER_TOKEN });
  await tk(world, { route: "work/finish", token: PLANNER_TOKEN });
  grant(world, { rev: SECOND_REV, role: "verifier", stepKey: null, tag: "verifier05", token: NEXT_VERIFIER_TOKEN });
  return tk(world, { route: "work/start", token: NEXT_VERIFIER_TOKEN });
}

function firstValidationFindings(world: TkWorld): readonly PlanFinding[] {
  const state = world.store.loadState(PLAN);
  if (state === null) {
    throw new Error("expected plan state");
  }
  const [first] = state.validations;
  if (!first) {
    throw new Error("expected validation");
  }
  return first.findings;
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

async function loadAndCheckout(world: TkWorld): Promise<{ readonly checkout: TkAnswer; readonly loaded: TkAnswer }> {
  const loaded = await tk(world, { method: "GET", route: "plan/load", token: PLANNER_TOKEN });
  const checkout = await tk(world, { method: "GET", route: "plan/checkout", token: PLANNER_TOKEN });
  return { checkout, loaded };
}

const IMPLEMENTER_TOKEN = "implementer-token-0001-secret";
const SAVE_BODY = { baseRev: NO_REV, draft: DRAFT };

async function forbiddenStatuses(world: TkWorld): Promise<readonly number[]> {
  const answers = [
    await tk(world, { body: SAVE_BODY, plan: OTHER_PLAN, route: "plan/save", token: PLANNER_TOKEN }),
    await tk(world, { body: SAVE_BODY, route: "plan/save", token: VERIFIER_TOKEN }),
    await tk(world, { body: { action: "start" }, route: "step/update", token: PLANNER_TOKEN }),
    await tk(world, { body: { stepKey: "beta" }, route: "work/start", token: IMPLEMENTER_TOKEN }),
  ];
  return answers.map((answer) => answer.status);
}

async function missingAndUnknownStatuses(world: TkWorld): Promise<readonly number[]> {
  const missing = await tk(world, { body: SAVE_BODY, route: "plan/save", token: null });
  const unknown = await tk(world, { body: SAVE_BODY, route: "plan/save", token: "unknown" });
  return [missing.status, unknown.status];
}

async function impersonationStatuses(world: TkWorld): Promise<readonly number[]> {
  const stranger = { answer: RECORDED_ANSWER, number: FIRST_REV, onBehalfOf: "github:3" };
  const invented = { answer: "invented", number: FIRST_REV, onBehalfOf: RECORDED_MEMBER };
  const first = await tk(world, { body: stranger, route: "question/answer", token: PLANNER_TOKEN });
  const second = await tk(world, { body: invented, route: "question/answer", token: PLANNER_TOKEN });
  return [first.status, second.status];
}

function grantPlanner(world: TkWorld): void {
  grant(world, { role: "planner", stepKey: null, tag: "planner01", token: PLANNER_TOKEN });
}

function grantImplementer(world: TkWorld): void {
  grant(world, { role: "implementer", stepKey: "alpha", tag: "implement01", token: IMPLEMENTER_TOKEN });
}

const REVIEWER_TOKEN = "reviewer-token-0001-secret";
const PR_URL = "https://example.test/pr/1";

async function driveImplementer(world: TkWorld): Promise<{
  readonly brief: unknown;
  readonly finished: TkAnswer;
  readonly submitted: TkAnswer;
}> {
  grantImplementer(world);
  const started = await tk(world, { route: "work/start", token: IMPLEMENTER_TOKEN });
  const submitted = await tk(world, {
    body: { action: "submit_for_review", prUrl: PR_URL },
    route: "step/update",
    token: IMPLEMENTER_TOKEN,
  });
  const finished = await tk(world, { body: { concern: "flaky" }, route: "work/finish", token: IMPLEMENTER_TOKEN });
  return { brief: started.body["brief"], finished, submitted };
}

async function driveReviewer(world: TkWorld): Promise<TkAnswer> {
  grant(world, { role: "reviewer", stepKey: "alpha", tag: "reviewer01", token: REVIEWER_TOKEN });
  await tk(world, { route: "work/start", token: REVIEWER_TOKEN });
  return tk(world, { body: { verdict: "approve" }, route: "step/validate", token: REVIEWER_TOKEN });
}

export {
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
};
