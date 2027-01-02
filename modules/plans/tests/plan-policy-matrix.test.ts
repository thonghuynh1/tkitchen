import { AT, makePlan, makeState } from "./check-moves-fixtures.ts";
import type { Actor, PlanAction, PlanCommand, PlanLifecycle, PlanStatus } from "../index.ts";
import { applyPlanAction, isLegal } from "../index.ts";
import { expect, it } from "vitest";
import { defineDecisionTable } from "../../testing/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

type MatrixActionKind = "approve" | "close" | "hand_over" | "reject" | "skip" | "submit";
type MatrixKey = `${PlanStatus}:${MatrixActionKind}`;

interface MatrixDecision {
  readonly legal: "allow" | "refuse";
  readonly nextStatus: PlanStatus;
}

interface ActionSpec {
  readonly action: PlanAction;
  readonly actor: Actor;
  readonly command: PlanCommand;
}

const ONE = 1;
const OWNER: Actor = { id: userIdFromGithub(ONE), kind: "owner" };
const ROUTER: Actor = { kind: "router" };

const PLAN_STATUSES: readonly PlanStatus[] = ["draft", "pending_approval", "approved", "skipped", "closed"];
const MATRIX_ACTIONS: readonly MatrixActionKind[] = ["submit", "approve", "reject", "hand_over", "skip", "close"];

const MATRIX_KEYS: readonly MatrixKey[] = PLAN_STATUSES.flatMap((status) =>
  MATRIX_ACTIONS.map((actionKind): MatrixKey => `${status}:${actionKind}`),
);

const ACTION_SPECS: Readonly<Record<MatrixActionKind, ActionSpec>> = {
  approve: { action: { kind: "approve", rev: ONE }, actor: OWNER, command: { kind: "approve", rev: ONE } },
  close: { action: { kind: "close" }, actor: OWNER, command: { kind: "close" } },
  hand_over: { action: { kind: "hand_over", rev: ONE }, actor: OWNER, command: { kind: "hand_over", rev: ONE } },
  reject: { action: { kind: "reject", rev: ONE }, actor: OWNER, command: { kind: "reject", rev: ONE } },
  skip: {
    action: { kind: "skip", reason: "not needed" },
    actor: OWNER,
    command: { kind: "skip", reason: "not needed" },
  },
  submit: { action: { kind: "submit" }, actor: ROUTER, command: { kind: "submit" } },
};

const PLAN_LIFECYCLE_TABLE = defineDecisionTable<MatrixKey, MatrixDecision>(MATRIX_KEYS, {
  "approved:approve": { legal: "refuse", nextStatus: "approved" },
  "approved:close": { legal: "allow", nextStatus: "closed" },
  "approved:hand_over": { legal: "allow", nextStatus: "approved" },
  "approved:reject": { legal: "refuse", nextStatus: "approved" },
  "approved:skip": { legal: "refuse", nextStatus: "approved" },
  "approved:submit": { legal: "refuse", nextStatus: "approved" },
  "closed:approve": { legal: "refuse", nextStatus: "closed" },
  "closed:close": { legal: "refuse", nextStatus: "closed" },
  "closed:hand_over": { legal: "refuse", nextStatus: "closed" },
  "closed:reject": { legal: "refuse", nextStatus: "closed" },
  "closed:skip": { legal: "refuse", nextStatus: "closed" },
  "closed:submit": { legal: "refuse", nextStatus: "closed" },
  "draft:approve": { legal: "refuse", nextStatus: "draft" },
  "draft:close": { legal: "allow", nextStatus: "closed" },
  "draft:hand_over": { legal: "refuse", nextStatus: "draft" },
  "draft:reject": { legal: "refuse", nextStatus: "draft" },
  "draft:skip": { legal: "allow", nextStatus: "skipped" },
  "draft:submit": { legal: "allow", nextStatus: "pending_approval" },
  "pending_approval:approve": { legal: "allow", nextStatus: "approved" },
  "pending_approval:close": { legal: "allow", nextStatus: "closed" },
  "pending_approval:hand_over": { legal: "refuse", nextStatus: "pending_approval" },
  "pending_approval:reject": { legal: "allow", nextStatus: "draft" },
  "pending_approval:skip": { legal: "refuse", nextStatus: "pending_approval" },
  "pending_approval:submit": { legal: "refuse", nextStatus: "pending_approval" },
  "skipped:approve": { legal: "refuse", nextStatus: "skipped" },
  "skipped:close": { legal: "refuse", nextStatus: "skipped" },
  "skipped:hand_over": { legal: "refuse", nextStatus: "skipped" },
  "skipped:reject": { legal: "refuse", nextStatus: "skipped" },
  "skipped:skip": { legal: "refuse", nextStatus: "skipped" },
  "skipped:submit": { legal: "refuse", nextStatus: "skipped" },
});

function stateForStatus(status: PlanStatus): PlanLifecycle {
  if (status === "approved") {
    return makeState({ plan: makePlan({ approvedRev: ONE, status }) });
  }
  return makeState({ plan: makePlan({ status }) });
}

function observeCell(status: PlanStatus, actionKind: MatrixActionKind): MatrixDecision {
  const state = stateForStatus(status);
  const spec = ACTION_SPECS[actionKind];
  const legality = isLegal(state, spec.command, spec.actor);
  const applied = applyPlanAction(state, { action: spec.action, at: AT, by: spec.actor });
  if (legality.ok && applied.kind === "done") {
    return { legal: "allow", nextStatus: applied.next.plan.status };
  }
  if (!legality.ok && applied.kind === "refused") {
    return { legal: "refuse", nextStatus: status };
  }
  throw new Error(`legality/apply mismatch for ${status}:${actionKind}`);
}

it("verifies exhaustive plan lifecycle transition matrix with zero uncovered cells", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const observed = new Set<MatrixKey>();
  const actualRows = PLAN_STATUSES.flatMap((status) =>
    MATRIX_ACTIONS.map((actionKind) => {
      const key: MatrixKey = `${status}:${actionKind}`;
      observed.add(key);
      return { key, outcome: observeCell(status, actionKind) };
    }),
  );

  expect(PLAN_LIFECYCLE_TABLE.missingCoverage(observed)).toStrictEqual([]);
  expect(actualRows).toStrictEqual(PLAN_LIFECYCLE_TABLE.entries());
});
