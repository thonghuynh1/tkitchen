import { DatabaseSync, SimStore } from "./plans-storage.ts";
import { ONE, ZERO } from "./plans-fixture.ts";
import { CrashError } from "../faults/crash.ts";
import type { PlanStoreFaults } from "../../modules/plans/index.ts";
import type { Reader } from "./plans-storage.ts";
import { SeededRandom } from "../world/rng.ts";

const CRASH_RATE = 0.15;
const CRASH_POINTS = ["after-begin", "before-commit", "after-commit"] as const;
const STORE_COUNT = 2;

type RaceKind = "staleSnapshotSave" | "sameVersionStepRace" | "busyFromOtherConnection";
type CrashPoint = (typeof CRASH_POINTS)[number];
type StoreIndex = typeof ZERO | typeof ONE;
type InvariantLabel = string;

interface PlansViolation {
  readonly action: string;
  readonly detail: string;
  readonly invariantId: InvariantLabel;
  readonly seed: number;
  readonly stepIndex: number;
}

interface PlansCoverage {
  crashPoints: Record<string, number>;
  races: Record<RaceKind, number>;
}

interface PlansSeedRun {
  coverage: PlansCoverage;
  seed: number;
  violations: PlansViolation[];
}

function tryClose(store: Readonly<SimStore>): boolean {
  try {
    store.close();
  } catch {
    return false;
  }
  return true;
}

class SeedState {
  public readonly dbPath: string;
  public readonly reader: Reader;
  public readonly rng: Pick<SeededRandom, "next" | "nextInt">;
  public readonly note = (invariant: InvariantLabel, detail: string): void => {
    this.violations.push({
      action: this.currentOp,
      detail,
      invariantId: invariant,
      seed: this.seed,
      stepIndex: this.index,
    });
  };
  private readonly seed: number;
  private readonly violations: PlansViolation[] = [];
  private readonly crashPoints: Record<string, number> = {};
  private readonly races: Record<RaceKind, number> = {
    busyFromOtherConnection: ZERO,
    sameVersionStepRace: ZERO,
    staleSnapshotSave: ZERO,
  };
  private armed: CrashPoint | null = null;
  private index = ZERO;
  private currentOp = "init";
  private readonly faults: PlanStoreFaults = {
    at: (point) => {
      if (this.armed === point) {
        this.armed = null;
        this.crashPoints[point] = (this.crashPoints[point] ?? ZERO) + ONE;
        throw new CrashError(`simulated crash at ${point}`);
      }
    },
  };
  private readonly stores: [SimStore | null, SimStore | null];

  public constructor(seed: number, dbPath: string) {
    this.seed = seed;
    this.dbPath = dbPath;
    this.rng = new SeededRandom(seed);
    this.stores = [this.openStore(), this.openStore()];
    this.reader = new DatabaseSync(dbPath, { readOnly: true });
  }

  public get stepIndex(): number {
    return this.index;
  }

  public begin(op: string): void {
    this.currentOp = op;
    this.index += ONE;
  }

  public label(op: string): void {
    this.currentOp = op;
  }

  public record(race: RaceKind): void {
    this.races[race] += ONE;
  }

  public summarize(): PlansSeedRun {
    return {
      coverage: { crashPoints: this.crashPoints, races: this.races },
      seed: this.seed,
      violations: this.violations,
    };
  }

  public armCrash(): void {
    if (this.rng.next() < CRASH_RATE) {
      this.armed = CRASH_POINTS[this.rng.nextInt(CRASH_POINTS.length)] ?? "after-begin";
    }
  }

  public disarmCrash(): void {
    this.armed = null;
  }

  public at(index: StoreIndex): SimStore {
    const store = this.stores[index] ?? this.openStore();
    this.stores[index] = store;
    return store;
  }

  public pickStore(): { readonly index: StoreIndex; readonly store: SimStore } {
    let index: StoreIndex = ZERO;
    if (this.rng.nextInt(STORE_COUNT) !== ZERO) {
      index = ONE;
    }
    return { index, store: this.at(index) };
  }

  public reopen(index: StoreIndex): void {
    this.closeStore(index);
    this.stores[index] = this.openStore();
  }

  public close(): void {
    this.closeStore(ZERO);
    this.closeStore(ONE);
    this.reader.close();
  }

  private openStore(): SimStore {
    return new SimStore(this.dbPath, this.faults);
  }

  private closeStore(index: StoreIndex): void {
    const store = this.stores[index];
    if (store !== null) {
      tryClose(store);
      this.stores[index] = null;
    }
  }
}

export { SeedState };
export type { PlansCoverage, PlansSeedRun, PlansViolation, RaceKind, StoreIndex };
