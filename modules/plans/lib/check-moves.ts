import type { Actor, PlanAction, PlanState, StepAction } from "./contract.ts";

export type PlanCommand =
  | { readonly kind: "answer_question"; readonly question: number }
  | { readonly kind: "approve" }
  | { readonly kind: "decide_escalation" }
  | { readonly kind: "plan" }
  | { readonly kind: "revise" }
  | { readonly kind: "verify" }
  | { readonly kind: "submit" }
  | { readonly kind: "hand_over" }
  | { readonly kind: "implement"; readonly stepKey: string }
  | { readonly kind: "review"; readonly stepKey: string }
  | { readonly kind: "rework"; readonly stepKey: string }
  | { readonly kind: "merge"; readonly stepKey: string }
  | { readonly kind: "step_failed"; readonly stepKey: string }
  | { readonly kind: "close" }
  | { readonly kind: "reject" }
  | { readonly kind: "force_submit" }
  | { readonly kind: "skip"; readonly reason?: string }
  | { readonly kind: "release"; readonly stepKey: string }
  | { readonly kind: "retry"; readonly stepKey: string }
  | { readonly kind: "replan" }
  | { readonly kind: "question" }
  | { readonly kind: "answer"; readonly question: number }
  | { readonly kind: "instruct"; readonly stepKey: string }
  | { readonly kind: "start"; readonly stepKey: string }
  | { readonly kind: "submit_for_review"; readonly stepKey: string }
  | { readonly kind: "review_start"; readonly stepKey: string }
  | { readonly kind: "request_changes"; readonly stepKey: string }
  | { readonly kind: "approve_review"; readonly stepKey: string }
  | { readonly kind: "comment_review"; readonly stepKey: string }
  | { readonly kind: "feedback"; readonly stepKey: string }
  | { readonly kind: "merged"; readonly stepKey: string }
  | { readonly kind: "fail"; readonly stepKey: string };

export type PlanMoveKind =
  | "plan"
  | "revise"
  | "replan"
  | "instruct"
  | "rework"
  | "question"
  | "answer"
  | "verify"
  | "submit"
  | "implement"
  | "review"
  | "merged"
  | "close";

export interface PlanMove {
  readonly kind: PlanMoveKind;
  readonly question?: number;
  readonly stepKey?: string;
}

export type LegalOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };
import { applyPlanAction, escalationDue } from "./plan-moves.ts";
import {
  currentValidations,
  dependenciesSettled,
  hasUnincorporatedAnswer,
  nextActions,
  planningActionKind,
  rejectedCurrent,
} from "./next-actions.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import { applyStepAction } from "./step-moves.ts";
import { isOpenQuestion } from "./questions.ts";

const AT = "";
const JUDGE_SESSION = "plansjudgemovesession";
const ZERO = 0;

function judgeActor(): Actor {
  if (!isSessionId(JUDGE_SESSION)) {
    throw new Error("bad judge session in check-moves");
  }
  return { kind: "judge", onBehalfOf: userIdFromGithub(1), sessionId: JUDGE_SESSION };
}

function ok(): LegalOutcome {
  return { ok: true };
}

function no(reason: string): LegalOutcome {
  return { ok: false, reason };
}

function ended(state: PlanState): LegalOutcome | null {
  if (state.plan.status === "closed" || state.plan.status === "skipped") {
    return no(`plan is ${state.plan.status}`);
  }
  return null;
}

function trialPlan(state: PlanState, action: PlanAction, actor: Actor): LegalOutcome {
  const outcome = applyPlanAction(state, { action, at: AT, by: actor });
  return outcome.kind === "done" ? ok() : no(outcome.reason);
}

function trialStep(state: PlanState, action: StepAction, stepKey: string, actor: Actor): LegalOutcome {
  const run = state.stepRuns.find((item) => item.key === stepKey);
  if (run === undefined) {
    return no("step has no run");
  }
  const outcome = applyStepAction(state, { action, by: actor, expectedVersion: run.version, key: stepKey });
  if (outcome.kind === "done") {
    return ok();
  }
  return no(outcome.kind === "stale" ? "stale step version" : outcome.reason);
}

function runOf(state: PlanState, stepKey: string | undefined) {
  if (stepKey === undefined) {
    return;
  }
  return state.stepRuns.find((item) => item.key === stepKey);
}

function isHanded(state: PlanState, stepKey: string | undefined): boolean {
  return stepKey !== undefined && state.handedSteps.some((step) => step.key === stepKey);
}

function abstractStep(state: PlanState, action: PlanCommand, actor: Actor): LegalOutcome | null {
  switch (action.kind) {
    case "implement": {
      if (actor.kind !== "router") {
        return no("only the router can implement");
      }
      const run = runOf(state, action.stepKey);
      if (!isHanded(state, action.stepKey) || run === undefined) {
        return no("step is not in the handed-over revision");
      }
      if (run.status !== "pending") {
        return no(`cannot implement a ${run.status} step`);
      }
      if (!dependenciesSettled(state, action.stepKey)) {
        return no("step dependencies are not done or awaiting_merge");
      }
      return ok();
    }
    case "review": {
      if (actor.kind !== "router") {
        return no("only the router can request a review");
      }
      const run = runOf(state, action.stepKey);
      if (!isHanded(state, action.stepKey) || run === undefined) {
        return no("step is not in the handed-over revision");
      }
      if (run.status !== "ready_for_review") {
        return no(`cannot review a ${run.status} step`);
      }
      return ok();
    }
    case "merge": {
      if (actor.kind !== "owner") {
        return no("only a person can merge");
      }
      const run = runOf(state, action.stepKey);
      if (!isHanded(state, action.stepKey) || run === undefined) {
        return no("step is not in the handed-over revision");
      }
      if (run.status !== "awaiting_merge") {
        return no(`cannot merge a ${run.status} step`);
      }
      return ok();
    }
    case "step_failed": {
      if (actor.kind !== "owner") {
        return no("only a person can act on a failed step");
      }
      const run = runOf(state, action.stepKey);
      if (!isHanded(state, action.stepKey) || run === undefined) {
        return no("step is not in the handed-over revision");
      }
      if (run.status !== "failed") {
        return no(`step is not failed`);
      }
      return ok();
    }
    case "instruct": {
      if (actor.kind !== "judge") {
        return no("only the judge can instruct");
      }
      const run = runOf(state, action.stepKey);
      if (!isHanded(state, action.stepKey) || run === undefined) {
        return no("step is not in the handed-over revision");
      }
      if (run.status === "done") {
        return no("cannot instruct a done step");
      }
      return ok();
    }
    case "rework": {
      if (actor.kind === "judge") {
        const run = runOf(state, action.stepKey);
        if (!isHanded(state, action.stepKey) || run === undefined) {
          return no("step is not in the handed-over revision");
        }
        if (run.status !== "changes_requested") {
          return no(`cannot rework a ${run.status} step`);
        }
        return ok();
      }
      if (actor.kind === "agent") {
        return trialStep(state, { kind: "rework" }, action.stepKey, actor);
      }
      return no("only the judge or an agent can rework");
    }
    default: {
      return null;
    }
  }
}

export function isLegal(state: PlanState, action: PlanCommand, actor: Actor): LegalOutcome {
  const end = ended(state);
  if (end !== null) {
    return end;
  }
  const abstract = abstractStep(state, action, actor);
  if (abstract !== null) {
    return abstract;
  }
  switch (action.kind) {
    case "answer_question": {
      return trialPlan(state, { answer: "answer", kind: "answer", number: action.question }, actor);
    }
    case "answer": {
      return trialPlan(state, { answer: "answer", kind: "answer", number: action.question }, actor);
    }
    case "approve": {
      return trialPlan(state, { kind: "approve" }, actor);
    }
    case "reject": {
      return trialPlan(state, { kind: "reject" }, actor);
    }
    case "force_submit": {
      return trialPlan(state, { kind: "force_submit" }, actor);
    }
    case "skip": {
      return trialPlan(state, { kind: "skip", reason: action.reason ?? "reason" }, actor);
    }
    case "close": {
      return trialPlan(state, { kind: "close" }, actor);
    }
    case "submit": {
      return trialPlan(state, { kind: "submit" }, actor);
    }
    case "hand_over": {
      return trialPlan(state, { kind: "hand_over" }, actor);
    }
    case "question": {
      return trialPlan(state, { kind: "question", options: ["a"], text: "question" }, actor);
    }
    case "decide_escalation": {
      if (actor.kind !== "owner") {
        return no("only the owner can decide an escalation");
      }
      if (!escalationDue(state)) {
        return no("no escalation is due");
      }
      return ok();
    }
    case "plan": {
      if (actor.kind !== "judge") {
        return no("only the judge can plan");
      }
      return planningActionKind(state) === "plan" ? ok() : no("planning is not the next action");
    }
    case "revise": {
      if (actor.kind !== "judge") {
        return no("only the judge can revise");
      }
      return planningActionKind(state) === "revise" ? ok() : no("revising is not the next action");
    }
    case "replan": {
      if (actor.kind !== "judge") {
        return no("only the judge can replan");
      }
      return ok();
    }
    case "verify": {
      if (actor.kind === "router") {
        if (state.plan.status !== "draft") {
          return no(`cannot verify a ${state.plan.status} plan`);
        }
        if (state.questions.some((question) => isOpenQuestion(question))) {
          return no("an open question blocks verify");
        }
        if (state.plan.currentRev <= ZERO) {
          return no("plan has no revision to verify");
        }
        if (rejectedCurrent(state)) {
          return no("current revision was rejected");
        }
        if (hasUnincorporatedAnswer(state)) {
          return no("an answer is not incorporated");
        }
        if (currentValidations(state).length > ZERO) {
          return no("current revision is already validated");
        }
        return ok();
      }
      if (actor.kind === "agent" || actor.kind === "judge") {
        return trialPlan(state, { concerns: "", kind: "validate", verdict: "ready" }, actor);
      }
      return no("only the router, a judge or an agent can verify");
    }
    case "start": {
      return trialStep(state, { kind: "start" }, action.stepKey, actor);
    }
    case "submit_for_review": {
      return trialStep(
        state,
        { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
        action.stepKey,
        actor,
      );
    }
    case "review_start": {
      return trialStep(state, { kind: "review_start" }, action.stepKey, actor);
    }
    case "request_changes": {
      return trialStep(state, { kind: "request_changes" }, action.stepKey, actor);
    }
    case "approve_review": {
      return trialStep(state, { kind: "approve_review" }, action.stepKey, actor);
    }
    case "comment_review": {
      return trialStep(state, { kind: "comment_review" }, action.stepKey, actor);
    }
    case "feedback": {
      return trialStep(state, { kind: "feedback" }, action.stepKey, actor);
    }
    case "merged": {
      return trialStep(state, { kind: "merged" }, action.stepKey, actor);
    }
    case "fail": {
      return trialStep(state, { kind: "fail" }, action.stepKey, actor);
    }
    case "release": {
      return trialStep(state, { kind: "release" }, action.stepKey, actor);
    }
    case "retry": {
      return trialStep(state, { kind: "retry" }, action.stepKey, actor);
    }
    case "implement":
    case "review":
    case "rework":
    case "merge":
    case "step_failed":
    case "instruct": {
      return no("unhandled abstract command");
    }
  }
}

const JUDGE_KINDS: readonly PlanMove["kind"][] = [
  "plan",
  "revise",
  "replan",
  "instruct",
  "rework",
  "question",
  "answer",
];
const ROUTER_KINDS: readonly PlanMove["kind"][] = ["verify", "submit", "implement", "review", "merged", "close"];

function commandForMove(state: PlanState, move: PlanMove): PlanCommand | null {
  switch (move.kind) {
    case "plan": {
      return { kind: "plan" };
    }
    case "revise": {
      return { kind: "revise" };
    }
    case "replan": {
      return { kind: "replan" };
    }
    case "question": {
      return { kind: "question" };
    }
    case "answer": {
      const number = move.question ?? state.questions.find((question) => isOpenQuestion(question))?.number;
      if (number === undefined) {
        return null;
      }
      return { kind: "answer", question: number };
    }
    case "verify": {
      return { kind: "verify" };
    }
    case "submit": {
      return { kind: "submit" };
    }
    case "close": {
      return { kind: "close" };
    }
    case "implement": {
      return move.stepKey === undefined ? null : { kind: "implement", stepKey: move.stepKey };
    }
    case "review": {
      return move.stepKey === undefined ? null : { kind: "review", stepKey: move.stepKey };
    }
    case "merged": {
      return move.stepKey === undefined ? null : { kind: "merged", stepKey: move.stepKey };
    }
    case "rework": {
      return move.stepKey === undefined ? null : { kind: "rework", stepKey: move.stepKey };
    }
    case "instruct": {
      return move.stepKey === undefined ? null : { kind: "instruct", stepKey: move.stepKey };
    }
  }
}

function simulate(state: PlanState, move: PlanMove): PlanState {
  switch (move.kind) {
    case "replan": {
      return {
        currentWrittenBySession: null,
        decisions: [],
        handedSteps: [],
        plan: {
          ...state.plan,
          approvedRev: null,
          currentHash: null,
          currentRev: ZERO,
          endedAt: null,
          handedOverRev: null,
          revision: null,
          skipReason: null,
          status: "draft",
        },
        questions: [],
        stepRuns: [],
        validations: [],
      };
    }
    case "plan":
    case "revise": {
      const rev = state.plan.currentRev + 1;
      return {
        ...state,
        plan: { ...state.plan, currentRev: rev, status: "draft" },
        questions: state.questions.map((question) =>
          question.answer === null ? question : { ...question, incorporatedIn: rev },
        ),
      };
    }
    case "verify": {
      return {
        ...state,
        validations: [
          ...state.validations,
          { at: AT, concerns: "", rev: state.plan.currentRev, session: JUDGE_SESSION, verdict: "ready" as const },
        ],
      };
    }
    case "submit":
    case "close": {
      const outcome = applyPlanAction(state, {
        action: move.kind === "submit" ? { kind: "submit" } : { kind: "close" },
        at: AT,
        by: { kind: "router" },
      });
      return outcome.kind === "done" ? outcome.next : state;
    }
    case "implement": {
      return {
        ...state,
        stepRuns: state.stepRuns.map((run) =>
          run.key === move.stepKey ? { ...run, status: "in_progress" as const, version: run.version + 1 } : run,
        ),
      };
    }
    case "review": {
      return {
        ...state,
        stepRuns: state.stepRuns.map((run) =>
          run.key === move.stepKey ? { ...run, status: "in_review" as const, version: run.version + 1 } : run,
        ),
      };
    }
    case "merged": {
      return {
        ...state,
        stepRuns: state.stepRuns.map((run) =>
          run.key === move.stepKey ? { ...run, status: "done" as const, version: run.version + 1 } : run,
        ),
      };
    }
    case "rework": {
      return {
        ...state,
        stepRuns: state.stepRuns.map((run) =>
          run.key === move.stepKey ? { ...run, status: "in_progress" as const, version: run.version + 1 } : run,
        ),
      };
    }
    case "question": {
      const number = state.questions.reduce((max, question) => Math.max(max, question.number), ZERO) + 1;
      return {
        ...state,
        questions: [
          ...state.questions,
          {
            answer: null,
            answeredAt: null,
            answeredBy: null,
            assumption: null,
            incorporatedIn: null,
            number,
            options: ["a"],
            recommended: null,
            text: "question",
          },
        ],
      };
    }
    case "answer": {
      const number = move.question ?? state.questions.find((question) => isOpenQuestion(question))?.number;
      return {
        ...state,
        questions: state.questions.map((question) =>
          question.number === number
            ? { ...question, answer: "answer", answeredAt: AT, answeredBy: "github:1" }
            : question,
        ),
      };
    }
    case "instruct": {
      return state;
    }
  }
}

const LISTED_KINDS = new Set<PlanMove["kind"]>([
  "plan",
  "revise",
  "rework",
  "verify",
  "submit",
  "implement",
  "review",
  "merged",
  "close",
]);

function isListed(state: PlanState, move: PlanMove, taker: "router" | "judge"): boolean {
  if (!LISTED_KINDS.has(move.kind)) {
    return true;
  }
  let kind: string = move.kind;
  if (move.kind === "merged") {
    kind = "merge";
  }
  return nextActions(state).some(
    (action) =>
      action.kind === kind && action.stepKey === move.stepKey && (kind === "merge" || action.takenBy === taker),
  );
}

export function checkMoves(state: PlanState, moves: readonly PlanMove[], taker: "router" | "judge"): LegalOutcome {
  const allowed = taker === "judge" ? JUDGE_KINDS : ROUTER_KINDS;
  const actor: Actor = taker === "router" ? { kind: "router" } : judgeActor();
  let current = state;
  for (const move of moves) {
    if (!allowed.includes(move.kind)) {
      return no(`${move.kind} is a ${taker === "judge" ? "router" : "judge"} move, not a ${taker} move`);
    }
    const command = commandForMove(current, move);
    if (command === null) {
      return no(`${move.kind} needs a target`);
    }
    const legal = isLegal(current, command, actor);
    if (!legal.ok) {
      return legal;
    }
    if (!isListed(current, move, taker)) {
      return no(`${move.kind} is not on the to-do list`);
    }
    current = simulate(current, move);
  }
  return ok();
}
