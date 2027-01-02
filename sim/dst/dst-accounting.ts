import type { TestCase as HegelTestCase, stateful } from "@hegeldev/hegel";

type TestCase = Readonly<HegelTestCase>;

interface DstInvariant<State> {
  readonly armed: (state: State) => boolean;
  readonly holds: (state: State) => boolean;
  readonly says: string;
}

interface DstInvariantStat {
  readonly armed: number;
  readonly evaluated: number;
  readonly fired: number;
}

interface DstStats {
  readonly invariants: Readonly<Record<string, DstInvariantStat>>;
  readonly machine: string;
  readonly paths: Readonly<Record<string, number>>;
  readonly rules: Readonly<Record<string, number>>;
}

interface PathTracker {
  readonly counts: () => Readonly<Record<string, number>>;
  readonly hit: (name: string) => void;
}

interface CounterBook {
  readonly assertFloors: (floors: Readonly<Record<string, number>>) => void;
  readonly merge: (entries: Readonly<Record<string, number>>) => void;
  readonly record: (name: string) => void;
  readonly snapshot: () => Readonly<Record<string, number>>;
}

interface InvariantTracker<State> {
  readonly assertFloor: (floor: number) => void;
  readonly stats: () => DstInvariantStat;
  readonly wrapped: Readonly<stateful.InvariantOptions<State>>;
}

interface FloorCheck {
  readonly counts: ReadonlyMap<string, number>;
  readonly floor: number;
  readonly known: ReadonlySet<string> | undefined;
  readonly label: string;
  readonly name: string;
}

type NamedEntry<Value> = readonly [string, Value];

const ZERO = 0;
const ONE = 1;

function compareNamedEntry<Value>(left: NamedEntry<Value>, right: NamedEntry<Value>): number {
  return left[ZERO].localeCompare(right[ZERO]);
}

function createPathTracker(): PathTracker {
  const hits = new Map<string, number>();
  function hit(name: string): void {
    hits.set(name, (hits.get(name) ?? ZERO) + ONE);
  }
  function counts(): Readonly<Record<string, number>> {
    return Object.fromEntries(hits);
  }
  return { counts, hit };
}

function checkOneFloor(check: FloorCheck): void {
  if (check.known && !check.known.has(check.name)) {
    throw new Error(`${check.label}: Unknown ${check.name}`);
  }
  const actual = check.counts.get(check.name) ?? ZERO;
  if (actual < check.floor) {
    throw new Error(`${check.label}: ${check.name} hit ${actual} times, below floor ${check.floor}`);
  }
}

function createCounterBook(machineName: string, kind: "path" | "rule", known?: ReadonlySet<string>): CounterBook {
  const counts = new Map<string, number>();
  const label = `${machineName}: ${kind} floors`;
  function record(name: string): void {
    counts.set(name, (counts.get(name) ?? ZERO) + ONE);
  }
  function merge(entries: Readonly<Record<string, number>>): void {
    for (const [name, count] of Object.entries(entries)) {
      counts.set(name, (counts.get(name) ?? ZERO) + count);
    }
  }
  function assertFloors(floors: Readonly<Record<string, number>>): void {
    for (const [name, floor] of Object.entries(floors)) {
      checkOneFloor({ counts, floor, known, label, name });
    }
  }
  function snapshot(): Readonly<Record<string, number>> {
    return Object.fromEntries([...counts.entries()].toSorted(compareNamedEntry));
  }
  return { assertFloors, merge, record, snapshot };
}

function trackInvariant<State>(name: string, invariant: DstInvariant<State>): InvariantTracker<State> {
  let evaluated = ZERO;
  let armed = ZERO;
  let fired = ZERO;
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
  function stats(): DstInvariantStat {
    return { armed, evaluated, fired };
  }
  return { assertFloor, stats, wrapped: { alwaysCheck: true, check } };
}

function buildTrackers<State>(
  machineName: string,
  invariantsMap: Readonly<Record<string, DstInvariant<State>>>,
): {
  readonly invariants: Readonly<Record<string, Readonly<stateful.InvariantOptions<State>>>>;
  readonly trackers: ReadonlyMap<string, InvariantTracker<State>>;
} {
  const trackers = new Map(
    Object.entries(invariantsMap).map(([name, invariant]: readonly [string, DstInvariant<State>]) => [
      name,
      trackInvariant(`${machineName}: ${name}`, invariant),
    ]),
  );
  const invariants = Object.fromEntries(
    [...trackers].map(([name, tracker]: readonly [string, InvariantTracker<State>]) => [name, tracker.wrapped]),
  );
  return { invariants, trackers };
}

function assertInvariantFloors<State>(
  machineName: string,
  floors: Readonly<Record<string, number>>,
  trackers: ReadonlyMap<string, InvariantTracker<State>>,
): void {
  for (const [name, floor] of Object.entries(floors)) {
    const tracker = trackers.get(name);
    if (!tracker) {
      throw new Error(`${machineName}: Unknown invariant in armed floors: ${name}`);
    }
    tracker.assertFloor(floor);
  }
}

function invariantStatsOf<State>(
  trackers: ReadonlyMap<string, InvariantTracker<State>>,
): Readonly<Record<string, DstInvariantStat>> {
  const sorted = [...trackers.entries()].toSorted(compareNamedEntry);
  return Object.fromEntries(
    sorted.map((entry: NamedEntry<InvariantTracker<State>>) => [entry[ZERO], entry[ONE].stats()]),
  );
}

function resolveInvariantFloors(
  names: readonly string[],
  explicit: Readonly<Record<string, number>>,
  optional: readonly string[],
): Readonly<Record<string, number>> {
  const optionalSet = new Set(optional);
  const resolved: Record<string, number> = { ...explicit };
  for (const name of names) {
    if (!optionalSet.has(name) && !(name in resolved)) {
      resolved[name] = ONE;
    }
  }
  return resolved;
}

export type { CounterBook, DstInvariant, DstInvariantStat, DstStats, InvariantTracker, PathTracker };
export {
  assertInvariantFloors,
  buildTrackers,
  createCounterBook,
  createPathTracker,
  invariantStatsOf,
  resolveInvariantFloors,
};
