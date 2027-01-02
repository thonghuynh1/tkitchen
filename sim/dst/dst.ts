import type { CounterBook, DstInvariant, DstStats, InvariantTracker } from "./dst-accounting.ts";
import {
  HealthCheck,
  Hegel,
  TestCase as HegelTestCase,
  NondeterminismStrictness,
  Phase,
  registerProfile,
  stateful,
} from "@hegeldev/hegel";
import { TestRunner, assert, inject } from "vitest";
import {
  assertInvariantFloors,
  buildTrackers,
  createCounterBook,
  invariantStatsOf,
  resolveInvariantFloors,
} from "./dst-accounting.ts";
import type { RunnerTestCase } from "vitest";
import type { TraceEntry } from "./dst-trace.ts";

type TestCase = Readonly<HegelTestCase>;
type Rule<State> = (tc: TestCase, state: State) => void | Promise<void>;

interface TraceConfig<State> {
  readonly projectState: (state: State) => unknown;
  readonly rules: Readonly<Record<string, Rule<State>>>;
  readonly takeEffects: ((state: State) => readonly string[]) | undefined;
}

interface DstMachine<State> {
  readonly name: string;
  readonly initial: (tc: TestCase) => State | Promise<State>;
  readonly teardown?: (state: State) => void | Promise<void>;
  readonly rules: Readonly<Record<string, Rule<State>>>;
  readonly invariants: Readonly<Record<string, DstInvariant<State>>>;
  readonly armedFloors?: Readonly<Record<string, number>>;
  readonly optionalInvariants?: readonly string[];
  readonly pathFloors?: Readonly<Record<string, number>>;
  readonly paths?: (state: State) => Readonly<Record<string, number>>;
  readonly projectState?: (state: State) => unknown;
  readonly ruleFloors?: Readonly<Record<string, number>>;
  readonly stepCount?: number;
  readonly takeEffects?: (state: State) => readonly string[];
  readonly testCases?: number;
  readonly traceRuns?: number;
}

declare module "vitest" {
  interface ProvidedContext {
    dstSkipFloors?: boolean;
    dstTracing: boolean;
  }

  interface TaskMeta {
    dstStats?: DstStats;
    dstTrace?: readonly TraceEntry[];
    dstTraceFiles?: Readonly<Record<string, readonly TraceEntry[]>>;
  }
}

interface Example<State> {
  readonly finishCase: () => void;
  readonly machine: stateful.StateMachine<State>;
  readonly state: State;
}

interface Run<State> {
  readonly finish: () => void;
  readonly options: Readonly<stateful.RunOptions>;
  readonly start: (tc: TestCase) => Promise<Example<State>>;
}

interface CaseTrace<State> {
  readonly entries: readonly TraceEntry[];
  readonly rules: Readonly<Record<string, Rule<State>>>;
}

interface StartContext<State> {
  readonly countedRules: Readonly<Record<string, Rule<State>>>;
  readonly invariants: Readonly<Record<string, Readonly<stateful.InvariantOptions<State>>>>;
  readonly maxTraces: number;
  readonly onPaths: (entries: Readonly<Record<string, number>>) => void;
  readonly onTrace: (entries: readonly TraceEntry[]) => void;
  readonly traceCount: () => number;
  readonly tracing: boolean;
}

const PROFILE = {
  nondeterminismStrictness: NondeterminismStrictness.Error,
  suppressHealthCheck: [HealthCheck.TooSlow],
};
const SMOKE_CASES = 20;
const FAST_CASES = 100;
const DEEP_CASES = 2000;
const DEFAULT_TRACE_RUNS = 50;

registerProfile("smoke", { ...PROFILE, phases: [Phase.Generate], testCases: SMOKE_CASES });
registerProfile("fast", { ...PROFILE, testCases: FAST_CASES });
registerProfile("deep", { ...PROFILE, testCases: DEEP_CASES });

async function recordAfter(pending: Readonly<Promise<void>>, record: () => void): Promise<void> {
  await pending;
  record();
}

function traceRule<State>(rule: Rule<State>, record: () => void): Rule<State> {
  function apply(tc: TestCase, state: State): void | Promise<void> {
    const outcome = rule(tc, state);
    if (outcome instanceof Promise) {
      return recordAfter(outcome, record);
    }
    record();
  }
  return apply;
}

function stepEntry<State>(name: string, state: State, config: TraceConfig<State>): TraceEntry {
  if (config.takeEffects) {
    return { action: name, effects: config.takeEffects(state), state: config.projectState(state) };
  }
  return { action: name, state: config.projectState(state) };
}

function caseTrace<State>(config: TraceConfig<State>, state: State): CaseTrace<State> {
  const entries: TraceEntry[] = [{ action: null, state: config.projectState(state) }];
  const wrapped = Object.fromEntries(
    Object.entries(config.rules).map(([name, rule]: readonly [string, Rule<State>]) => [
      name,
      traceRule(rule, () => {
        entries.push(stepEntry(name, state, config));
      }),
    ]),
  );
  return { entries, rules: wrapped };
}

function isTracingEnabled(): boolean {
  try {
    return inject("dstTracing");
  } catch {
    return false;
  }
}

function isFloorSkipped(): boolean {
  try {
    return inject("dstSkipFloors") === true;
  } catch {
    return false;
  }
}

function countRules<State>(
  rules: Readonly<Record<string, Rule<State>>>,
  onRule: (name: string) => void,
): Readonly<Record<string, Rule<State>>> {
  return Object.fromEntries(
    Object.entries(rules).map(([name, rule]: readonly [string, Rule<State>]) => [
      name,
      traceRule(rule, () => {
        onRule(name);
      }),
    ]),
  );
}

function startCase<State>(machine: DstMachine<State>, state: State, context: StartContext<State>): Example<State> {
  function collectPaths(): void {
    if (machine.paths) {
      context.onPaths(machine.paths(state));
    }
  }
  if (!context.tracing || !machine.projectState || context.traceCount() >= context.maxTraces) {
    return {
      finishCase: collectPaths,
      machine: { invariants: context.invariants, rules: context.countedRules },
      state,
    };
  }
  const { entries, rules } = caseTrace(
    { projectState: machine.projectState, rules: context.countedRules, takeEffects: machine.takeEffects },
    state,
  );
  function finishCase(): void {
    collectPaths();
    context.onTrace(entries);
  }
  return { finishCase, machine: { invariants: context.invariants, rules }, state };
}

function verifyFloors<State>(
  machine: DstMachine<State>,
  trackers: ReadonlyMap<string, InvariantTracker<State>>,
  books: { readonly pathCounts: CounterBook; readonly ruleCounts: CounterBook },
): void {
  const floors = resolveInvariantFloors(
    Object.keys(machine.invariants),
    machine.armedFloors ?? {},
    machine.optionalInvariants ?? [],
  );
  assertInvariantFloors(machine.name, floors, trackers);
  books.ruleCounts.assertFloors(machine.ruleFloors ?? {});
  books.pathCounts.assertFloors(machine.pathFloors ?? {});
}

function prepareRun<State>(machine: DstMachine<State>): Run<State> {
  const { invariants, trackers } = buildTrackers(machine.name, machine.invariants);
  const ruleCounts = createCounterBook(machine.name, "rule", new Set(Object.keys(machine.rules)));
  const pathCounts = createCounterBook(machine.name, "path");
  const countedRules = countRules(machine.rules, ruleCounts.record);
  const tracing = isTracingEnabled();
  const traces: (readonly TraceEntry[])[] = [];
  function finish(): void {
    const task = TestRunner.getCurrentTest<RunnerTestCase>();
    task.meta.dstStats = {
      invariants: invariantStatsOf(trackers),
      machine: machine.name,
      paths: pathCounts.snapshot(),
      rules: ruleCounts.snapshot(),
    };
    if (!isFloorSkipped()) {
      verifyFloors(machine, trackers, { pathCounts, ruleCounts });
    }
    if (tracing && machine.projectState) {
      task.meta.dstTrace = traces.flat();
    }
  }
  async function start(tc: TestCase): Promise<Example<State>> {
    const state = await machine.initial(tc);
    return startCase(machine, state, {
      countedRules,
      invariants,
      maxTraces: machine.traceRuns ?? DEFAULT_TRACE_RUNS,
      onPaths: pathCounts.merge,
      onTrace: (entries: readonly TraceEntry[]) => {
        traces.push(entries);
      },
      traceCount: () => traces.length,
      tracing,
    });
  }
  return { finish, options: { stepCount: machine.stepCount ?? stateful.DEFAULT_STEP_COUNT }, start };
}

async function runDstAsync<State>(machine: DstMachine<State>): Promise<void> {
  const run = prepareRun(machine);
  const runner = new Hegel(async (tc: TestCase) => {
    assert.instanceOf(tc, HegelTestCase);
    const example = await run.start(tc);
    try {
      await stateful.runAsync(tc, example.machine, example.state, run.options);
      example.finishCase();
    } finally {
      if (machine.teardown) {
        await machine.teardown(example.state);
      }
    }
  }).databaseKey(machine.name);
  if (typeof machine.testCases === "number") {
    runner.settings({ testCases: machine.testCases });
  }
  await runner.run();
  run.finish();
}

export type { DstMachine, TestCase };
export { runDstAsync };
