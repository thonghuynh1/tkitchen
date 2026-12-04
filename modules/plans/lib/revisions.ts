import type { ApplySaveOutcome, Plan, PlanDraft, PlanSaveInput, PlanStepDraft } from "./contract.ts";
import { createHash } from "node:crypto";

const ONE = 1;
const STEP_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const VISITED = 2;
const VISITING = 1;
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

interface CycleSearch {
  readonly found: string[];
  readonly indexes: Map<string, number>;
  readonly stack: string[];
  readonly state: Map<string, number>;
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

function visitDependency(dep: string, search: CycleSearch): void {
  if (search.state.get(dep) === VISITING) {
    const start = search.stack.indexOf(dep);
    search.found.push(`dependency cycle: ${[...search.stack.slice(start), dep].join(" -> ")}`);
  } else if (!search.state.has(dep)) {
    search.state.set(dep, VISITING);
    search.stack.push(dep);
  }
}

function finishTop(key: string, search: CycleSearch): void {
  search.stack.pop();
  search.state.set(key, VISITED);
}

function advanceTop(byKey: ReadonlyMap<string, PlanStepDraft>, search: CycleSearch): void {
  const key = search.stack[search.stack.length - ONE];
  if (typeof key !== "string") {
    return;
  }
  const deps = depsOf(byKey, key);
  const index = search.indexes.get(key) ?? ZERO;
  if (index >= deps.length) {
    finishTop(key, search);
    return;
  }
  search.indexes.set(key, index + ONE);
  const dep = deps[index];
  if (typeof dep === "string" && byKey.has(dep)) {
    visitDependency(dep, search);
  }
}

function runSearch(byKey: ReadonlyMap<string, PlanStepDraft>, search: CycleSearch): void {
  while (search.stack.length > ZERO && search.found.length === ZERO) {
    advanceTop(byKey, search);
  }
}

function cycleError(steps: readonly PlanStepDraft[]): string | null {
  const byKey = mapByKey(steps);
  const search: CycleSearch = { found: [], indexes: new Map(), stack: [], state: new Map() };
  for (const step of steps) {
    if (!search.state.has(step.key)) {
      search.state.set(step.key, VISITING);
      search.stack.push(step.key);
      runSearch(byKey, search);
    }
    if (search.found.length > ZERO) {
      break;
    }
  }
  return search.found[ZERO] ?? null;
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
  const errors = [...keyErrors(steps), ...dependencyErrors(steps, known)];
  const cycle = cycleError(steps);
  if (cycle !== null) {
    errors.push(cycle);
  }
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
