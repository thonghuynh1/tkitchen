import { LETTER_A, LETTER_B, agent, judge } from "./plans-trace-world.ts";
import type { Letter, ModelPlan, StepCommand, TraceWorld } from "./plans-trace-world.ts";
import { OWNER, ROUTER } from "./plans-oracle.ts";

const ZERO = 0;
const ONE = 1;
const MAX_REV = 2;
const LIVE = new Set<string>(["draft", "pending_approval", "approved"]);
type Part = "draft" | "run";
type Move = Readonly<{ name: string; run: () => void }>;
type Add = (name: string, run: () => void) => void;
type World = Readonly<Pick<TraceWorld, "act" | "isFresh" | "open" | "peek" | "save" | "seen" | "setSeen" | "step">>;
type Position = Readonly<{ plan: ModelPlan; part: Part; ending: boolean }>;
function eligibleRevision(plan: ModelPlan): boolean {
  return plan.rev > ZERO && plan.rejected[plan.rev] !== true && plan.incorporated;
}
function readyToRoute(plan: ModelPlan): boolean {
  return plan.status === "draft" && plan.question !== "open" && !plan.escalated && eligibleRevision(plan);
}
function selectedLetters(part: Part, run: Letter): readonly Letter[] {
  if (part === "draft") {
    return [LETTER_A, LETTER_B];
  }
  return [run];
}
function verdictsFor({ part, plan }: Position): readonly ("ready" | "not_ready")[] {
  if (part === "draft" && plan.notReadyStreak === ZERO) {
    return ["ready", "not_ready"];
  }
  return ["ready"];
}
function traceFindings(
  verdict: "not_ready" | "ready",
): readonly { readonly level: "blocker"; readonly text: string }[] {
  if (verdict === "not_ready") {
    return [{ level: "blocker", text: "trace blocker" }];
  }
  return [];
}
function addVerifications(world: World, position: Position, add: Add): void {
  const { part, plan } = position;
  if (!readyToRoute(plan) || plan.validation[plan.rev] !== null) {
    return;
  }
  const letters = selectedLetters(part, LETTER_B).filter((letter) => plan.writers[plan.rev] !== letter);
  for (const letter of letters) {
    for (const verdict of verdictsFor(position)) {
      add(`router.verify.${letter}.${verdict}`, () => {
        world.act({ findings: traceFindings(verdict), kind: "validate", rev: plan.rev }, agent(letter));
      });
    }
  }
}
function endingDraft(ending: boolean, status: string): boolean {
  return ending && status === "draft";
}
function addOwnerMoves(world: World, { ending, plan }: Position, add: Add): void {
  if (endingDraft(ending, plan.status)) {
    add("owner.skip", () => {
      world.act({ kind: "skip", reason: "trace" }, OWNER);
    });
  }
  if (plan.question === "none") {
    add("judge.ask", () => {
      world.act({ kind: "question", options: ["a"], text: "Which?" }, judge(LETTER_A));
    });
  }
  if (plan.question === "open") {
    add("person.answer", () => {
      world.act({ answer: "a", kind: "answer", number: ONE }, OWNER);
    });
  }
  if (plan.status === "pending_approval") {
    add("owner.reject", () => {
      world.act({ kind: "reject", rev: plan.rev }, OWNER);
    });
  }
}
function handOverReady(plan: ModelPlan): boolean {
  return plan.status === "approved" && plan.handedOverRev !== plan.approvedRev;
}
function addHandOver(world: World, plan: ModelPlan, add: Add): void {
  const approved = plan.approvedRev;
  if (handOverReady(plan) && approved !== null) {
    add("owner.handOver", () => {
      world.act({ kind: "hand_over", rev: approved }, OWNER);
    });
  }
}
function addApprovals(world: World, plan: ModelPlan, add: Add): void {
  const { verdict } = plan.validation[plan.rev] ?? { verdict: null };
  if (readyToRoute(plan) && verdict === "ready") {
    add("router.submit", () => {
      world.act({ kind: "submit" }, ROUTER);
    });
  }
  if (plan.status === "pending_approval") {
    add("owner.approve", () => {
      world.act({ kind: "approve", rev: plan.rev }, OWNER);
    });
  }
  addHandOver(world, plan, add);
}
function handedKeys(plan: ModelPlan): readonly string[] {
  if (plan.handedOverRev === null) {
    return [];
  }
  if (plan.contents[plan.handedOverRev] === "full") {
    return ["s0", "s1"];
  }
  return ["s0"];
}
function settled(plan: ModelPlan, key: string): boolean {
  if (key !== "s1" || !handedKeys(plan).includes("s0")) {
    return true;
  }
  const { status } = plan.runs["s0"] ?? { status: null };
  return status === "done" || status === "awaiting_merge";
}
type StepFacts = Readonly<{ key: string; plan: ModelPlan; run: ModelPlan["runs"][string] }>;
function stepAdder(world: World, key: string, add: Add): (name: string, command: StepCommand) => void {
  return (name: string, command: StepCommand): void => {
    add(name, () => {
      world.step(key, command);
    });
  };
}
function addReview(world: World, { key, run }: StepFacts, add: Add): void {
  const step = stepAdder(world, key, add);
  if (run.status === "ready_for_review") {
    step(`router.review.${key}.B`, { action: { kind: "review_start" }, by: agent(LETTER_B) });
  }
  if (run.status === "in_review") {
    if (run.verdicts === ZERO) {
      step(`reviewer.requestChanges.${key}`, { action: { kind: "request_changes" }, by: agent(LETTER_B) });
    }
    step(`reviewer.approve.${key}`, { action: { kind: "approve_review" }, by: agent(LETTER_B) });
  }
  if (run.status === "awaiting_merge") {
    step(`router.feedback.${key}`, { action: { kind: "feedback" }, by: ROUTER });
    step(`router.merged.${key}`, { action: { kind: "merged" }, by: ROUTER });
  }
}
function addAgentMoves(world: World, { key, run }: StepFacts, add: Add): void {
  if (run.session !== null && !world.isFresh(key)) {
    add(`agent.peek.${key}`, () => {
      world.peek(key);
    });
  }
  if (run.status === "in_progress" && run.session === LETTER_A) {
    const step = stepAdder(world, key, add);
    const stale = !world.isFresh(key);
    step(`agent.submitForReview.${key}.A`, {
      action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
      by: agent(LETTER_A),
      stale,
    });
    step(`agent.fail.${key}.A`, { action: { kind: "fail" }, by: agent(LETTER_A), stale });
  }
}
function addStepMoves(world: World, facts: StepFacts, add: Add): void {
  const { key, plan, run } = facts;
  const step = stepAdder(world, key, add);
  if (run.status === "pending" && settled(plan, key)) {
    step(`router.implement.${key}.A`, { action: { kind: "start" }, by: agent(LETTER_A) });
  }
  addReview(world, facts, add);
  if (run.status === "changes_requested") {
    step(`judge.rework.${key}`, { action: { kind: "rework" }, by: agent(LETTER_A) });
  }
  if (run.status === "failed") {
    step(`owner.retry.${key}`, { action: { kind: "retry" }, by: OWNER });
  }
  addAgentMoves(world, facts, add);
}
function isFinished(plan: ModelPlan, handed: readonly string[]): boolean {
  return (
    plan.status === "approved" &&
    plan.handedOverRev === plan.approvedRev &&
    handed.every((key) => (plan.runs[key] ?? { status: null }).status === "done")
  );
}
function addRouterMoves(world: World, plan: ModelPlan, add: Add): void {
  const handed = handedKeys(plan);
  for (const key of handed) {
    const run = plan.runs[key];
    if (run) {
      addStepMoves(world, { key, plan, run }, add);
    }
  }
  if (isFinished(plan, handed)) {
    add("router.close", () => {
      world.act({ kind: "close" }, ROUTER);
    });
  }
}
function addSaveMoves(world: World, { part, plan }: Position, add: Add): void {
  if (plan.rev >= MAX_REV) {
    return;
  }
  for (const letter of selectedLetters(part, LETTER_A)) {
    add(`judge.save.${letter}.full`, () => {
      world.save({ content: "full", letter });
    });
    add(`judge.save.${letter}.short`, () => {
      world.save({ content: "short", letter });
    });
  }
}
function addReads(world: World, plan: ModelPlan, add: Add): void {
  for (const letter of selectedLetters("draft", LETTER_A)) {
    if (world.seen(letter) !== plan.rev) {
      add(`judge.read.${letter}`, () => {
        world.setSeen(letter, plan.rev);
      });
    }
  }
}
function addDraftMoves(world: World, position: Position, add: Add): void {
  addOwnerMoves(world, position, add);
  addReads(world, position.plan, add);
}
function addPlanMoves(world: World, position: Position, add: Add): void {
  const { ending, part, plan } = position;
  if (ending) {
    add("owner.close", () => {
      world.act({ kind: "close" }, OWNER);
    });
  }
  if (part === "draft") {
    addDraftMoves(world, position, add);
  }
  addSaveMoves(world, position, add);
  addVerifications(world, position, add);
  addApprovals(world, plan, add);
  if (part === "run") {
    addRouterMoves(world, plan, add);
  }
}
function movesFor(world: World, plan: ModelPlan | null, flags: Readonly<{ ending: boolean; part: Part }>): Move[] {
  const moves: Move[] = [];
  if (plan === null) {
    return [
      {
        name: "open",
        run: () => {
          world.open();
        },
      },
    ];
  }
  if (LIVE.has(plan.status) && (flags.part === "run" || plan.handedOverRev === null)) {
    addPlanMoves(world, { ...flags, plan }, (name, run) => {
      moves.push({ name, run });
    });
  }
  return moves;
}
export type { Part, World };
export { movesFor };
