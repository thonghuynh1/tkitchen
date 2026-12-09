import type { AdvanceSummary, PlanRouterDeps } from "./contract.ts";
import type { NextAction, PlanId, PlanState, WorkRequest, WorkStatus } from "../../plans/index.ts";
import { mechanicalWorkRev, routerRequester, routerWorkId, workActionKey, workActionRole } from "./routing.ts";
import type { MechanicalWorkRole } from "./routing.ts";
import { nextActions } from "../../plans/index.ts";

const EMPTY_COUNT = 0;
const FIRST_PASS = 0;
const MAX_MECHANICAL_PASSES = 16;
const PASS_INCREMENT = 1;
const OPEN_WORK: ReadonlySet<WorkStatus> = new Set(["requested", "running", "starting"]);

interface WorkRequestSpec {
  readonly at: string;
  readonly rev: number;
  readonly role: MechanicalWorkRole;
  readonly stepKey: string | null;
}

class MechanicalAdvancer {
  private readonly applied: ("submit" | "close")[] = [];
  private readonly deps: PlanRouterDeps;
  private readonly planId: PlanId;
  private readonly queued: { readonly role: MechanicalWorkRole; readonly stepKey: string | null }[] = [];
  private readonly seenWork = new Set<string>();
  private shouldWakeDispatcher = false;

  public constructor(deps: PlanRouterDeps, planId: PlanId) {
    this.deps = deps;
    this.planId = planId;
  }

  public run(): AdvanceSummary {
    try {
      this.runPasses();
    } finally {
      if (this.shouldWakeDispatcher) {
        this.deps.wakeDispatcher();
      }
    }
    return { applied: this.applied, queued: this.queued };
  }

  private runPasses(): void {
    for (let pass = FIRST_PASS; pass < MAX_MECHANICAL_PASSES; pass += PASS_INCREMENT) {
      if (!this.runSinglePass()) {
        break;
      }
    }
  }

  private runSinglePass(): boolean {
    const state = this.deps.plans.loadState(this.planId);
    if (state === null || this.deps.isHeld(state.plan.cardId)) {
      return false;
    }
    const routerActions = nextActions(state).filter((action) => action.takenBy === "router");
    if (routerActions.length === EMPTY_COUNT) {
      return false;
    }
    const at = this.deps.clock.now().toISOString();
    return this.applyActions(routerActions, state, at);
  }

  private applyActions(routerActions: readonly NextAction[], state: PlanState, at: string): boolean {
    for (const action of routerActions) {
      if (action.kind === "submit" || action.kind === "close") {
        if (this.applyStateTransition(action.kind, at)) {
          return true;
        }
      } else {
        this.enqueueMechanicalAction(action, state, at);
      }
    }
    return false;
  }

  private applyStateTransition(kind: "submit" | "close", at: string): boolean {
    const outcome = this.deps.plans.act({
      action: { kind },
      at,
      by: { kind: "router" },
      planId: this.planId,
    });
    if (outcome.kind === "done") {
      this.applied.push(kind);
      return true;
    }
    return false;
  }

  private enqueueMechanicalAction(action: Readonly<NextAction>, state: PlanState, at: string): void {
    const role = workActionRole(action);
    if (role === null) {
      return;
    }
    const stepKey = action.stepKey ?? null;
    const rev = mechanicalWorkRev(role, state);
    const dedupeKey = workActionKey(role, stepKey, rev);
    if (this.seenWork.has(dedupeKey)) {
      return;
    }
    this.seenWork.add(dedupeKey);
    this.enqueuePlanWork({ at, rev, role, stepKey });
  }

  private workFor(spec: WorkRequestSpec): readonly WorkRequest[] {
    return this.deps.plans
      .listWork(this.planId)
      .filter((work) => work.role === spec.role && work.stepKey === spec.stepKey && work.rev === spec.rev);
  }

  private enqueuePlanWork(spec: WorkRequestSpec): void {
    const earlier = this.workFor(spec);
    if (earlier.some((work) => OPEN_WORK.has(work.status))) {
      return;
    }
    const attempt = earlier.length;
    const outcome = this.deps.plans.enqueueWork({
      at: spec.at,
      brief: null,
      executor: null,
      id: routerWorkId({ attempt, planId: this.planId, rev: spec.rev, role: spec.role, stepKey: spec.stepKey }),
      planId: this.planId,
      requestedBy: routerRequester(attempt),
      resumeFrom: null,
      rev: spec.rev,
      role: spec.role,
      stepKey: spec.stepKey,
    });
    if (outcome.kind === "queued") {
      this.queued.push({ role: spec.role, stepKey: spec.stepKey });
      this.shouldWakeDispatcher = true;
    }
  }
}

function advanceMechanicalPlan(deps: PlanRouterDeps, planId: PlanId): AdvanceSummary {
  return new MechanicalAdvancer(deps, planId).run();
}

export { advanceMechanicalPlan };
