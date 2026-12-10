import {
  AGENT_A,
  AGENT_B,
  JUDGE,
  ONE,
  OWNER,
  ROUTER,
  ZERO,
  agentForSession,
  otherAgent,
} from "./brain-agreement-actors.ts";
import type { Actor, PlanCommand, PlanLifecycle, StepRun, applyPlanAction, applyStepAction } from "../index.ts";

interface PlanCase {
  readonly action: Parameters<typeof applyPlanAction>[typeof ONE]["action"];
  readonly by: Actor;
  readonly command: PlanCommand;
}
interface StepCase {
  readonly action: Parameters<typeof applyStepAction>[typeof ONE]["action"];
  readonly by: Actor;
  readonly command: PlanCommand & { readonly expectedVersion: number; readonly stepKey: string };
}

const QUESTION = { kind: "question", options: ["a"], text: "Which?" } as const;

function submissionCases(rev: number, approved: number): readonly PlanCase[] {
  return [
    { action: { kind: "submit" }, by: ROUTER, command: { kind: "submit" } },
    { action: { kind: "submit" }, by: OWNER, command: { kind: "submit" } },
    { action: { kind: "approve", rev }, by: OWNER, command: { kind: "approve", rev } },
    { action: { kind: "approve", rev }, by: ROUTER, command: { kind: "approve", rev } },
    { action: { kind: "reject", rev }, by: OWNER, command: { kind: "reject", rev } },
    { action: { kind: "hand_over", rev: approved }, by: OWNER, command: { kind: "hand_over", rev: approved } },
    { action: { kind: "approve", rev: rev + ONE }, by: OWNER, command: { kind: "approve", rev: rev + ONE } },
    { action: { kind: "reject", rev: rev + ONE }, by: OWNER, command: { kind: "reject", rev: rev + ONE } },
    {
      action: { kind: "hand_over", rev: approved + ONE },
      by: OWNER,
      command: { kind: "hand_over", rev: approved + ONE },
    },
    { action: { kind: "skip", reason: "x" }, by: OWNER, command: { kind: "skip", reason: "x" } },
    { action: { kind: "close" }, by: OWNER, command: { kind: "close" } },
    { action: { kind: "close" }, by: ROUTER, command: { kind: "close" } },
    { action: { kind: "force_submit" }, by: OWNER, command: { kind: "force_submit" } },
    {
      action: { decision: "submit", kind: "decide_escalation" },
      by: OWNER,
      command: { decision: "submit", kind: "decide_escalation" },
    },
    {
      action: { decision: "revise", kind: "decide_escalation" },
      by: OWNER,
      command: { decision: "revise", kind: "decide_escalation" },
    },
  ];
}

function questionAndValidationCases(rev: number): readonly PlanCase[] {
  return [
    { action: QUESTION, by: JUDGE, command: { kind: "question", options: ["a"], text: "Which?" } },
    { action: QUESTION, by: ROUTER, command: { kind: "question", options: ["a"], text: "Which?" } },
    {
      action: { kind: "question", options: [], text: "Which?" },
      by: JUDGE,
      command: { kind: "question", options: [], text: "Which?" },
    },
    {
      action: { kind: "question", options: ["a"], text: " " },
      by: JUDGE,
      command: { kind: "question", options: ["a"], text: " " },
    },
    { action: { answer: "a", kind: "answer", number: ONE }, by: OWNER, command: { kind: "answer", question: ONE } },
    { action: { answer: "a", kind: "answer", number: ONE }, by: JUDGE, command: { kind: "answer", question: ONE } },
    {
      action: { findings: [], kind: "validate", rev },
      by: AGENT_B,
      command: { kind: "verify", rev },
    },
    {
      action: { findings: [], kind: "validate", rev: rev + ONE },
      by: AGENT_B,
      command: { kind: "verify", rev: rev + ONE },
    },
  ];
}

function planCases(state: PlanLifecycle): readonly PlanCase[] {
  const { currentRev, approvedRev } = state.plan;
  return [...submissionCases(currentRev, approvedRev ?? ZERO), ...questionAndValidationCases(currentRev)];
}

function startCases(
  { key: stepKey, version: expectedVersion }: StepRun,
  holder: Actor,
  other: Actor,
): readonly StepCase[] {
  return [
    { action: { kind: "start" }, by: AGENT_A, command: { expectedVersion, kind: "start", stepKey } },
    {
      action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
      by: holder,
      command: { expectedVersion, kind: "submit_for_review", prUrl: "https://example.invalid/pr", stepKey },
    },
    {
      action: { kind: "submit_for_review", prUrl: "" },
      by: holder,
      command: { expectedVersion, kind: "submit_for_review", prUrl: "", stepKey },
    },
    { action: { kind: "review_start" }, by: other, command: { expectedVersion, kind: "review_start", stepKey } },
  ];
}

function reviewCases(
  { key: stepKey, version: expectedVersion }: StepRun,
  holder: Actor,
  reviewer: Actor,
): readonly StepCase[] {
  return [
    {
      action: { kind: "request_changes" },
      by: reviewer,
      command: { expectedVersion, kind: "request_changes", stepKey },
    },
    { action: { kind: "request_changes" }, by: holder, command: { expectedVersion, kind: "request_changes", stepKey } },
    { action: { kind: "approve_review" }, by: reviewer, command: { expectedVersion, kind: "approve_review", stepKey } },
    { action: { kind: "approve_review" }, by: holder, command: { expectedVersion, kind: "approve_review", stepKey } },
    { action: { kind: "comment_review" }, by: reviewer, command: { expectedVersion, kind: "comment_review", stepKey } },
    { action: { kind: "comment_review" }, by: holder, command: { expectedVersion, kind: "comment_review", stepKey } },
  ];
}

function endCases({ key: stepKey, version: expectedVersion }: StepRun, holder: Actor): readonly StepCase[] {
  return [
    { action: { kind: "feedback" }, by: ROUTER, command: { expectedVersion, kind: "feedback", stepKey } },
    { action: { kind: "rework" }, by: AGENT_A, command: { expectedVersion, kind: "rework", stepKey } },
    { action: { kind: "merged" }, by: ROUTER, command: { expectedVersion, kind: "merged", stepKey } },
    { action: { kind: "fail" }, by: holder, command: { expectedVersion, kind: "fail", stepKey } },
    { action: { kind: "release" }, by: holder, command: { expectedVersion, kind: "release", stepKey } },
    { action: { kind: "retry" }, by: OWNER, command: { expectedVersion, kind: "retry", stepKey } },
  ];
}

function stepCases(runItem: StepRun): readonly StepCase[] {
  const holder = agentForSession(runItem.session);
  const other = otherAgent(runItem.session);
  const reviewer = agentForSession(runItem.reviewSession ?? other.sessionId);
  return [
    ...startCases(runItem, holder, other),
    ...reviewCases(runItem, holder, reviewer),
    ...endCases(runItem, holder),
  ];
}

export type { PlanCase, StepCase };
export { planCases, stepCases };
