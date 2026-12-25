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
import type { RunnerTestCase } from "vitest";

type TestCase = Readonly<HegelTestCase>;
type Rule<State> = (tc: TestCase, state: State) => void | Promise<void>;

interface DstInvariant<State> {
  readonly armed: (state: State) => boolean;
  readonly holds: (state: State) => boolean;
  readonly says: string;
}

interface DstMachine<State> {
  readonly name: string;
  readonly initial: (tc: TestCase) => State | Promise<State>;
  readonly teardown?: (state: State) => void | Promise<void>;
  readonly rules: Readonly<Record<string, Rule<State>>>;
  readonly invariants: Readonly<Record<string, DstInvariant<State>>>;
  readonly armedFloors?: Readonly<Record<string, number>>;
  readonly projectState?: (state: State) => unknown;
  readonly stepCount?: number;
  readonly testCases?: number;
  readonly traceRuns?: number;
}

interface TraceEntry {
  readonly action: string | null;
  readonly state: unknown;
  readonly stutter?: true;
}

declare module "vitest" {
  interface ProvidedContext {
    dstSkipFloors?: boolean;
    dstTracing: boolean;
  }

  interface TaskMeta {
    dstTrace?: readonly TraceEntry[];
    dstTraceFiles?: Readonly<Record<string, readonly TraceEntry[]>>;
  }
}

interface Tracker<State> {
  readonly assertFloor: (floor: number) => void;
  readonly wrapped: Readonly<stateful.InvariantOptions<State>>;
}

interface Example<State> {
  readonly keepTrace?: () => void;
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

const PROFILE = {
  nondeterminismStrictness: NondeterminismStrictness.Error,
  suppressHealthCheck: [HealthCheck.TooSlow],
};
const ONE = 1;
const SMOKE_CASES = 20;
const FAST_CASES = 100;
const DEEP_CASES = 2000;
const DEFAULT_TRACE_RUNS = 50;

registerProfile("smoke", { ...PROFILE, phases: [Phase.Generate], testCases: SMOKE_CASES });
registerProfile("fast", { ...PROFILE, testCases: FAST_CASES });
registerProfile("deep", { ...PROFILE, testCases: DEEP_CASES });

function trackInvariant<State>(name: string, invariant: DstInvariant<State>): Tracker<State> {
  let evaluated = 0;
  let armed = 0;
  let fired = 0;
  function check(_tc: TestCase, state: State): void {
    evaluated += ONE;
    if (invariant.armed(state)) {
      armed += ONE;
      if (!invariant.holds(state)) {
        fired += ONE;
        throw new Error(`${name}: ${invariant.says}`);
      }
    }
  }
  function assertFloor(floor: number): void {
    if (armed < floor) {
      throw new Error(
        `${name} did not reach armed floor ${floor}: evaluated=${evaluated}, armed=${armed}, fired=${fired}`,
      );
    }
  }
  return { assertFloor, wrapped: { alwaysCheck: true, check } };
}

async function recordAfter(pending: Readonly<Promise<void>>, record: () => void): Promise<void> {
  await pending;
  record();
}

function traceRule<State>(rule: Rule<State>, record: () => void): Rule<State> {
  function apply(tc: TestCase, state: State): void | Promise<void> {
    const pending = rule(tc, state);
    if (pending instanceof Promise) {
      return recordAfter(pending, record);
    }
    record();
  }
  return apply;
}

function caseTrace<State>(
  projectState: (state: State) => unknown,
  rules: Readonly<Record<string, Rule<State>>>,
  state: State,
): CaseTrace<State> {
  const entries: TraceEntry[] = [{ action: null, state: projectState(state) }];
  const wrapped = Object.fromEntries(
    Object.entries(rules).map(([name, rule]: readonly [string, Rule<State>]) => [
      name,
      traceRule(rule, () => {
        entries.push({ action: name, state: projectState(state) });
      }),
    ]),
  );
  return { entries, rules: wrapped };
}

function assertFloors<State>(
  machineName: string,
  floors: Readonly<Record<string, number>>,
  trackers: ReadonlyMap<string, Tracker<State>>,
): void {
  for (const [name, floor] of Object.entries(floors)) {
    const tracker = trackers.get(name);
    if (!tracker) {
      throw new Error(`${machineName}: Unknown invariant in armed floors: ${name}`);
    }
    tracker.assertFloor(floor);
  }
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

function prepareRun<State>(machine: DstMachine<State>): Run<State> {
  const trackers = new Map(
    Object.entries(machine.invariants).map(([name, invariant]: readonly [string, DstInvariant<State>]) => [
      name,
      trackInvariant(`${machine.name}: ${name}`, invariant),
    ]),
  );
  const invariants = Object.fromEntries(
    [...trackers].map(([name, tracker]: readonly [string, Tracker<State>]) => [name, tracker.wrapped]),
  );
  const options = { stepCount: machine.stepCount ?? stateful.DEFAULT_STEP_COUNT };
  const { projectState } = machine;
  const tracing = isTracingEnabled();
  const maxTraces = machine.traceRuns ?? DEFAULT_TRACE_RUNS;
  const traces: (readonly TraceEntry[])[] = [];
  function finish(): void {
    if (!isFloorSkipped()) {
      assertFloors(machine.name, machine.armedFloors ?? {}, trackers);
    }
    if (tracing && projectState) {
      const task = TestRunner.getCurrentTest<RunnerTestCase>();
      task.meta.dstTrace = traces.flat();
    }
  }
  async function start(tc: TestCase): Promise<Example<State>> {
    const state = await machine.initial(tc);
    if (!tracing || !projectState || traces.length >= maxTraces) {
      return { machine: { invariants, rules: machine.rules }, state };
    }
    const { entries, rules } = caseTrace(projectState, machine.rules, state);
    function keepTrace(): void {
      traces.push(entries);
    }
    return { keepTrace, machine: { invariants, rules }, state };
  }
  return { finish, options, start };
}

async function runDstAsync<State>(machine: DstMachine<State>): Promise<void> {
  const run = prepareRun(machine);
  const runner = new Hegel(async (tc: TestCase) => {
    assert.instanceOf(tc, HegelTestCase);
    const example = await run.start(tc);
    try {
      await stateful.runAsync(tc, example.machine, example.state, run.options);
      if (example.keepTrace) {
        example.keepTrace();
      }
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

export type { DstInvariant, DstMachine, TestCase };
export { runDstAsync };
