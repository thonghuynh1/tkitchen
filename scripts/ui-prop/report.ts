import type { UiErrorBatch, UiPropRule, UiPropStat, UiSnapshot, UiViolation } from "./types.ts";

const ZERO = 0;
const ONE = 1;
const DEFAULT_DEADLINE_MS = 3000;

interface MutablePropStat {
  failed: number;
  readonly kind: "always" | "default" | "eventually";
  readonly name: string;
  satisfied: number;
  triggered: number;
}

interface PropEvaluator {
  readonly evaluate: (params: {
    readonly elapsedMs: number;
    readonly errors: UiErrorBatch;
    readonly snap: UiSnapshot;
  }) => readonly UiViolation[];
  readonly snapshotStats: () => readonly UiPropStat[];
}

interface StatRecorder {
  readonly fail: (name: string) => void;
  readonly satisfy: (name: string) => void;
  readonly trigger: (name: string) => void;
}

interface PendingHooks {
  readonly clear: (name: string) => void;
  readonly get: (name: string) => number | null;
  readonly set: (name: string, elapsedMs: number) => void;
}

function buildInitialStats(rules: readonly UiPropRule[]): Map<string, MutablePropStat> {
  const stats = new Map<string, MutablePropStat>([
    [
      "noUncaughtExceptions",
      { failed: ZERO, kind: "default", name: "noUncaughtExceptions", satisfied: ZERO, triggered: ZERO },
    ],
    ["noConsoleErrors", { failed: ZERO, kind: "default", name: "noConsoleErrors", satisfied: ZERO, triggered: ZERO }],
    ["noHttpErrorCodes", { failed: ZERO, kind: "default", name: "noHttpErrorCodes", satisfied: ZERO, triggered: ZERO }],
  ]);
  for (const rule of rules) {
    stats.set(rule.name, { failed: ZERO, kind: rule.kind, name: rule.name, satisfied: ZERO, triggered: ZERO });
  }
  return stats;
}

function formatRuleDetail(rule: UiPropRule, snap: UiSnapshot): string {
  if (rule.describe) {
    return rule.describe(snap);
  }
  return JSON.stringify(snap);
}

function isRuleActive(rule: UiPropRule, snap: UiSnapshot): boolean {
  if (rule.when) {
    return rule.when(snap);
  }
  return true;
}

function checkDefaultErrors(errors: UiErrorBatch, recorder: StatRecorder): UiViolation[] {
  const violations: UiViolation[] = [];
  const pairs: readonly (readonly [string, readonly string[]])[] = [
    ["noUncaughtExceptions", errors.exceptions],
    ["noConsoleErrors", errors.consoleErrors],
    ["noHttpErrorCodes", errors.httpErrors],
  ];
  for (const [name, list] of pairs) {
    recorder.trigger(name);
    if (list.length > ZERO) {
      recorder.fail(name);
      violations.push({ detail: list.join(" | "), property: name });
    }
  }
  return violations;
}

function evalAlwaysRule(rule: UiPropRule, snap: UiSnapshot, recorder: StatRecorder): UiViolation | null {
  if (!isRuleActive(rule, snap)) {
    return null;
  }
  recorder.trigger(rule.name);
  if (rule.check(snap)) {
    return null;
  }
  recorder.fail(rule.name);
  return { detail: formatRuleDetail(rule, snap), property: rule.name };
}

function checkPendingDeadline(params: {
  readonly elapsedMs: number;
  readonly pending: PendingHooks;
  readonly recorder: StatRecorder;
  readonly rule: UiPropRule;
  readonly since: number;
}): UiViolation | null {
  const limit = params.rule.withinMs ?? DEFAULT_DEADLINE_MS;
  if (params.elapsedMs - params.since > limit) {
    params.recorder.fail(params.rule.name);
    params.pending.clear(params.rule.name);
    return {
      detail: `Timed out after ${String(limit)}ms (since ${String(params.since)}ms)`,
      property: params.rule.name,
    };
  }
  return null;
}

function satisfyIfPending(params: {
  readonly name: string;
  readonly pending: PendingHooks;
  readonly recorder: StatRecorder;
  readonly since: number | null;
}): null {
  if (params.since !== null) {
    params.recorder.satisfy(params.name);
    params.pending.clear(params.name);
  }
  return null;
}

function evalEventuallyRule(params: {
  readonly elapsedMs: number;
  readonly pending: PendingHooks;
  readonly recorder: StatRecorder;
  readonly rule: UiPropRule;
  readonly snap: UiSnapshot;
}): UiViolation | null {
  const { elapsedMs, pending, recorder, rule, snap } = params;
  const since = pending.get(rule.name);
  if (rule.check(snap)) {
    return satisfyIfPending({ name: rule.name, pending, recorder, since });
  }
  if (since !== null) {
    return checkPendingDeadline({ elapsedMs, pending, recorder, rule, since });
  }
  if (isRuleActive(rule, snap)) {
    recorder.trigger(rule.name);
    pending.set(rule.name, elapsedMs);
  }
  return null;
}

function createStatRecorder(stats: ReadonlyMap<string, MutablePropStat>): StatRecorder {
  return {
    fail: (name): void => {
      const slot = stats.get(name);
      if (slot) {
        slot.failed += ONE;
      }
    },
    satisfy: (name): void => {
      const slot = stats.get(name);
      if (slot) {
        slot.satisfied += ONE;
      }
    },
    trigger: (name): void => {
      const slot = stats.get(name);
      if (slot) {
        slot.triggered += ONE;
      }
    },
  };
}

function copyStats(stats: ReadonlyMap<string, MutablePropStat>): readonly UiPropStat[] {
  const out: UiPropStat[] = [];
  for (const item of stats.values()) {
    out.push({
      failed: item.failed,
      kind: item.kind,
      name: item.name,
      satisfied: item.satisfied,
      triggered: item.triggered,
    });
  }
  return out;
}

function createPropEvaluator(rules: readonly UiPropRule[]): PropEvaluator {
  const stats = buildInitialStats(rules);
  const recorder = createStatRecorder(stats);
  const pendingMap = new Map<string, number>();
  const pending: PendingHooks = {
    clear: (name): void => {
      pendingMap.delete(name);
    },
    get: (name): number | null => pendingMap.get(name) ?? null,
    set: (name, elapsedMs): void => {
      pendingMap.set(name, elapsedMs);
    },
  };

  function evalOne(rule: UiPropRule, snap: UiSnapshot, elapsedMs: number): UiViolation | null {
    if (rule.kind === "always") {
      return evalAlwaysRule(rule, snap, recorder);
    }
    return evalEventuallyRule({ elapsedMs, pending, recorder, rule, snap });
  }

  function evaluate(params: {
    readonly elapsedMs: number;
    readonly errors: UiErrorBatch;
    readonly snap: UiSnapshot;
  }): readonly UiViolation[] {
    const violations = checkDefaultErrors(params.errors, recorder);
    for (const rule of rules) {
      const hit = evalOne(rule, params.snap, params.elapsedMs);
      if (hit !== null) {
        violations.push(hit);
      }
    }
    return violations;
  }

  return { evaluate, snapshotStats: (): readonly UiPropStat[] => copyStats(stats) };
}

export { createPropEvaluator };
export type { PropEvaluator };
