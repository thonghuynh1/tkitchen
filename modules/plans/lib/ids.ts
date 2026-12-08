const PLAN_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/u;
const RUN_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/u;
const WORK_ID_PATTERN = /^[A-Za-z0-9-]{8,}$/u;

type PlanId = string & { readonly planIdBrand: "PlanId" };

type RunId = string & { readonly runIdBrand: "RunId" };

type WorkId = string & { readonly workIdBrand: "WorkId" };

function isPlanId(value: string): value is PlanId {
  return PLAN_ID_PATTERN.test(value);
}

function isRunId(value: string): value is RunId {
  return RUN_ID_PATTERN.test(value);
}

function isWorkId(value: string): value is WorkId {
  return WORK_ID_PATTERN.test(value);
}

export { isPlanId, isRunId, isWorkId };
export type { PlanId, RunId, WorkId };
