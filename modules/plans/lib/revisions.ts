import type { ApplySaveOutcome, Plan, PlanDraft, PlanSaveInput, PlanStepDraft } from "./contract.ts";
import { createHash } from "node:crypto";

const ONE = 1;
const STEP_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const ZERO = 0;

function compareEntries(left: readonly [string, unknown], right: readonly [string, unknown]): number {
  if (left[ZERO] < right[ZERO]) {
    return -ONE;
  }
  if (left[ZERO] > right[ZERO]) {
    return ONE;
  }
  return ZERO;
}

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalValue(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).toSorted(compareEntries);
    const parts: string[] = [];
    for (const entry of entries) {
      parts.push(`${JSON.stringify(entry[ZERO])}:${canonicalValue(entry[ONE])}`);
    }
    return `{${parts.join(",")}}`;
  }
  const text = JSON.stringify(value);
  if (typeof text === "string") {
    return text;
  }
  return "null";
}

function hashDraft(draft: PlanDraft): string {
  return createHash("sha256").update(canonicalValue(draft), "utf8").digest("hex");
}

function keyErrors(steps: readonly PlanStepDraft[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    if (!STEP_KEY_PATTERN.test(step.key)) {
      errors.push(`invalid step key: "${step.key}"`);
    }
    if (seen.has(step.key)) {
      errors.push(`duplicate step key: "${step.key}"`);
    }
    seen.add(step.key);
  }
  return errors;
}

function dependencyErrors(steps: readonly PlanStepDraft[], known: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (!known.has(dep)) {
        errors.push(`unknown dependency "${dep}" for step "${step.key}"`);
      }
    }
  }
  return errors;
}

interface PathFrame {
  key: string;
  nextDep: number;
}

interface CycleEnumeration {
  readonly byKey: ReadonlyMap<string, PlanStepDraft>;
  readonly found: string[];
  readonly order: ReadonlyMap<string, number>;
  readonly seen: Set<string>;
}

function mapByKey(steps: readonly PlanStepDraft[]): Map<string, PlanStepDraft> {
  const byKey = new Map<string, PlanStepDraft>();
  for (const step of steps) {
    if (!byKey.has(step.key)) {
      byKey.set(step.key, step);
    }
  }
  return byKey;
}

function depsOf(byKey: ReadonlyMap<string, PlanStepDraft>, key: string): readonly string[] {
  const step = byKey.get(key);
  if (step) {
    return step.dependsOn;
  }
  return [];
}

function recordCycle(search: CycleEnumeration, path: readonly string[], start: string): void {
  const cycle = `dependency cycle: ${[...path, start].join(" -> ")}`;
  if (!search.seen.has(cycle)) {
    search.seen.add(cycle);
    search.found.push(cycle);
  }
}

function cyclesFrom(search: CycleEnumeration, start: string): void {
  const startOrder = search.order.get(start) ?? ZERO;
  const frames: PathFrame[] = [{ key: start, nextDep: ZERO }];
  const path: string[] = [start];
  const onPath = new Set<string>([start]);
  while (frames.length > ZERO) {
    const frame = frames[frames.length - ONE];
    if (!frame) {
      break;
    }
    const deps = depsOf(search.byKey, frame.key);
    if (frame.nextDep >= deps.length) {
      frames.pop();
      path.pop();
      onPath.delete(frame.key);
    } else {
      const dep = deps[frame.nextDep];
      frame.nextDep += ONE;
      if (typeof dep === "string" && search.byKey.has(dep)) {
        if (dep === start) {
          recordCycle(search, path, start);
        } else if (!onPath.has(dep) && (search.order.get(dep) ?? ZERO) > startOrder) {
          frames.push({ key: dep, nextDep: ZERO });
          path.push(dep);
          onPath.add(dep);
        }
      }
    }
  }
}

function cycleErrors(steps: readonly PlanStepDraft[]): string[] {
  const byKey = mapByKey(steps);
  const keys = [...byKey.keys()];
  const order = new Map<string, number>(keys.map((key, index) => [key, index]));
  const search: CycleEnumeration = { byKey, found: [], order, seen: new Set<string>() };
  for (const start of keys) {
    cyclesFrom(search, start);
  }
  return search.found;
}

function copyDraft(draft: PlanDraft): PlanDraft {
  return {
    body: draft.body,
    steps: draft.steps.map((step) => ({
      dependsOn: [...step.dependsOn],
      key: step.key,
      repo: step.repo,
      substeps: [...step.substeps],
      title: step.title,
    })),
  };
}

function applyValidSave(plan: Plan, input: PlanSaveInput): ApplySaveOutcome {
  const hash = hashDraft(input.draft);
  if (plan.currentRev > ZERO && hash === plan.currentHash) {
    return { kind: "unchanged", rev: plan.currentRev };
  }
  const rev = plan.currentRev + ONE;
  const next: Plan = { ...plan, currentHash: hash, currentRev: rev, revision: copyDraft(input.draft), status: "draft" };
  return { kind: "created", next, rev };
}

export function planHash(draft: PlanDraft): string {
  return hashDraft(draft);
}

export function checkSteps(steps: readonly PlanStepDraft[]): string[] {
  const known = new Set(steps.map((step) => step.key));
  const errors = [...keyErrors(steps), ...dependencyErrors(steps, known), ...cycleErrors(steps)];
  return errors;
}

export function applySave(plan: Plan, input: PlanSaveInput): ApplySaveOutcome {
  if (plan.status === "closed" || plan.status === "skipped") {
    return { kind: "refused", reason: `plan is ${plan.status}` };
  }
  if (input.baseRev !== plan.currentRev) {
    return { currentRev: plan.currentRev, kind: "conflict" };
  }
  const errors = checkSteps(input.draft.steps);
  if (errors.length > ZERO) {
    return { errors, kind: "invalid" };
  }
  return applyValidSave(plan, input);
}
