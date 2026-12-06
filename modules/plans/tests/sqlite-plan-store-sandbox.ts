import { KitchenStore } from "../../triggers/adapters.ts";
import type { SqlitePlanStore as PlanStore } from "../adapters.ts";
import { SqlitePlanStore } from "../adapters.ts";

type Database = ReturnType<typeof process.getBuiltinModule<"node:sqlite">>["DatabaseSync"];
type Faults = ConstructorParameters<typeof SqlitePlanStore>[typeof OPTIONS_INDEX];
const OPTIONS_INDEX = 1;
const CLEANUP_RETRIES = 3;

class PlanSandbox {
  public readonly dbPath: string;
  public readonly dir: string;
  private readonly plans: PlanStore[] = [];
  private readonly kitchens: KitchenStore[] = [];

  public constructor(dir: string) {
    this.dir = dir;
    this.dbPath = `${dir}/kitchen.db`;
  }

  public openPlans(path: string = this.dbPath, faults?: Faults): PlanStore {
    return this.trackPlan(new SqlitePlanStore(path, faults));
  }

  public trackPlan<Store extends PlanStore>(store: Store): Store {
    this.plans.push(store);
    return store;
  }

  public openKitchen(path: string): KitchenStore {
    const kitchen = new KitchenStore(path);
    this.kitchens.push(kitchen);
    return kitchen;
  }

  public databaseAt(path: string = this.dbPath, readOnly = false): InstanceType<Database> {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    return new DatabaseSync(path, { readOnly });
  }

  public rows(sql: string): readonly Readonly<Record<string, unknown>>[] {
    const db = this.databaseAt(this.dbPath, true);
    try {
      return db.prepare(sql).all();
    } finally {
      db.close();
    }
  }

  public close(): void {
    for (const store of this.plans) {
      store.close();
    }
    for (const store of this.kitchens) {
      store.close();
    }
  }
}

async function withPlanStore(run: (sandbox: Sandbox) => Promise<void> | void): Promise<void> {
  const { mkdtemp, rm } = process.getBuiltinModule("node:fs/promises");
  const { tmpdir } = process.getBuiltinModule("node:os");
  const dir = await mkdtemp(`${tmpdir()}/tkitchen-plans-`);
  const sandbox = new PlanSandbox(dir);
  try {
    await run(sandbox);
  } finally {
    sandbox.close();
    await rm(dir, { force: true, maxRetries: CLEANUP_RETRIES, recursive: true });
  }
}

type Sandbox = Readonly<PlanSandbox>;

function plainRow(row: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return { ...row };
}

export type { Sandbox };
export { plainRow, withPlanStore };
