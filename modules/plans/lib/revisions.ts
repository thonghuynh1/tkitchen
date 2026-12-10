import type { ApplySaveOutcome, Plan, PlanDraft, PlanSaveInput, PlanStepDraft } from "./contract.ts";
import { answerErrors } from "./plan-validation.ts";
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
function canonicalObject(value: object, serialize: (item: unknown) => string): string {
  const entries = Object.entries(value).toSorted(compareEntries);
  const parts: string[] = [];
  for (const entry of entries) {
    parts.push(`${JSON.stringify(entry[ZERO])}:${serialize(entry[ONE])}`);
  }
  return `{${parts.join(",")}}`;
}
function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalValue(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return canonicalObject(value, canonicalValue);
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
interface CycleEnumeration {
  readonly byKey: ReadonlyMap<string, PlanStepDraft>;
  readonly component: ReadonlyMap<string, number>;
  readonly record: (cycle: string) => void;
  readonly order: ReadonlyMap<string, number>;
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
interface FinishWalk {
  readonly byKey: ReadonlyMap<string, PlanStepDraft>;
  readonly record: (key: string) => void;
  readonly seen: (key: string) => boolean;
  readonly visit: (key: string) => void;
}
function visitFinish(walk: FinishWalk, key: string): void {
  walk.visit(key);
  for (const dep of depsOf(walk.byKey, key)) {
    if (walk.byKey.has(dep) && !walk.seen(dep)) {
      visitFinish(walk, dep);
    }
  }
  walk.record(key);
}
function finishOrder(byKey: ReadonlyMap<string, PlanStepDraft>, keys: readonly string[]): string[] {
  const finish: string[] = [];
  const visited = new Set<string>();
  const walk: FinishWalk = {
    byKey,
    record: (key) => {
      finish.push(key);
    },
    seen: (key) => visited.has(key),
    visit: (key) => {
      visited.add(key);
    },
  };
  for (const root of keys) {
    if (!walk.seen(root)) {
      visitFinish(walk, root);
    }
  }
  return finish;
}
function predecessorsOf(byKey: ReadonlyMap<string, PlanStepDraft>, keys: readonly string[]): Map<string, string[]> {
  const predecessors = new Map<string, string[]>(keys.map((key) => [key, []]));
  for (const key of keys) {
    for (const dep of depsOf(byKey, key)) {
      const list = predecessors.get(dep);
      if (list) {
        list.push(key);
      }
    }
  }
  return predecessors;
}
interface ComponentWalk {
  readonly component: Map<string, number>;
  readonly mark: number;
  readonly predecessors: ReadonlyMap<string, readonly string[]>;
}
function assignComponent(walk: ComponentWalk, key: string): void {
  walk.component.set(key, walk.mark);
  for (const predecessor of walk.predecessors.get(key) ?? []) {
    if (!walk.component.has(predecessor)) {
      assignComponent(walk, predecessor);
    }
  }
}
function stepComponents(byKey: ReadonlyMap<string, PlanStepDraft>, keys: readonly string[]): Map<string, number> {
  const predecessors = predecessorsOf(byKey, keys);
  const component = new Map<string, number>();
  let next = ZERO;
  for (const root of finishOrder(byKey, keys).toReversed()) {
    if (!component.has(root)) {
      assignComponent({ component, mark: next, predecessors }, root);
      next += ONE;
    }
  }
  return component;
}
type CycleLookup = Omit<CycleEnumeration, "record">;
interface QueueStep {
  readonly dep: string;
  readonly from: string;
  readonly predecessors: ReadonlyMap<string, string>;
  readonly search: CycleLookup;
}
function canQueue(step: QueueStep): boolean {
  const wanted = step.search.component.get(step.from) ?? ZERO;
  const found = step.search.component.get(step.dep) ?? ZERO;
  return step.search.byKey.has(step.dep) && !step.predecessors.has(step.dep) && found === wanted;
}
function pathPredecessors(search: CycleLookup, from: string): Map<string, string> {
  const predecessors = new Map<string, string>([[from, from]]);
  const queue: string[] = [from];
  for (const current of queue) {
    for (const dep of depsOf(search.byKey, current)) {
      if (canQueue({ dep, from, predecessors, search })) {
        predecessors.set(dep, current);
        queue.push(dep);
      }
    }
  }
  return predecessors;
}
function returnPath(search: CycleLookup, from: string, to: string): string[] | null {
  const predecessors = pathPredecessors(search, from);
  if (!predecessors.has(to)) {
    return null;
  }
  const path: string[] = [to];
  let current = to;
  while (current !== from) {
    current = predecessors.get(current) ?? from;
    path.push(current);
  }
  return path.toReversed();
}
function canonicalCycle(search: CycleLookup, keys: readonly string[]): string {
  const sorted = keys.toSorted((left, right) => (search.order.get(left) ?? ZERO) - (search.order.get(right) ?? ZERO));
  const start = sorted[ZERO] ?? "";
  const at = keys.indexOf(start);
  const rotated = [...keys.slice(at), ...keys.slice(ZERO, at)];
  return `dependency cycle: ${[...rotated, start].join(" -> ")}`;
}
function recordEdgeCycle(search: CycleEnumeration, source: string, dep: string): void {
  const path = returnPath(search, dep, source);
  if (path === null) {
    return;
  }
  const cycle = canonicalCycle(search, [source, ...path.slice(ZERO, path.length - ONE)]);
  search.record(cycle);
}
function componentSizes(component: ReadonlyMap<string, number>, keys: readonly string[]): Map<number, number> {
  const sizes = new Map<number, number>();
  for (const key of keys) {
    const id = component.get(key) ?? ZERO;
    sizes.set(id, (sizes.get(id) ?? ZERO) + ONE);
  }
  return sizes;
}
function isCyclicStart(search: CycleLookup, sizes: ReadonlyMap<number, number>, start: string): boolean {
  const size = sizes.get(search.component.get(start) ?? ZERO) ?? ZERO;
  return size > ONE || depsOf(search.byKey, start).includes(start);
}
function sameComponent(search: CycleLookup, source: string, dep: string): boolean {
  return (search.component.get(source) ?? ZERO) === (search.component.get(dep) ?? ZERO);
}
function recordStepCycles(search: CycleEnumeration, sizes: ReadonlyMap<number, number>, key: string): void {
  for (const dep of depsOf(search.byKey, key)) {
    if (search.byKey.has(dep) && sameComponent(search, key, dep) && isCyclicStart(search, sizes, key)) {
      recordEdgeCycle(search, key, dep);
    }
  }
}
function cycleErrors(steps: readonly PlanStepDraft[]): string[] {
  const byKey = mapByKey(steps);
  const keys = [...byKey.keys()];
  const order = new Map<string, number>(keys.map((key, index) => [key, index]));
  const component = stepComponents(byKey, keys);
  const sizes = componentSizes(component, keys);
  const found = new Set<string>();
  const search: CycleEnumeration = {
    byKey,
    component,
    order,
    record: (cycle) => {
      found.add(cycle);
    },
  };
  for (const key of keys) {
    recordStepCycles(search, sizes, key);
  }
  return [...found];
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
  return [...keyErrors(steps), ...dependencyErrors(steps, known), ...cycleErrors(steps)];
}
export function applySave(plan: Plan, input: PlanSaveInput): ApplySaveOutcome {
  if (plan.status === "closed" || plan.status === "skipped") {
    return { kind: "refused", reason: `plan is ${plan.status}` };
  }
  if (input.baseRev !== plan.currentRev) {
    return { currentRev: plan.currentRev, kind: "conflict" };
  }
  const errors = [...checkSteps(input.draft.steps), ...answerErrors(input.answers)];
  if (errors.length > ZERO) {
    return { errors, kind: "invalid" };
  }
  return applyValidSave(plan, input);
}
