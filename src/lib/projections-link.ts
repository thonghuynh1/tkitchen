const ZERO = 0;

interface ProjectionPlanSummary {
  readonly feature: string;
  readonly openDecisions: number;
  readonly publishState: string;
  readonly slug: string;
  readonly title: string;
  readonly totalDecisions: number;
}

interface ProjectionsIndexState {
  readonly available: boolean;
  readonly plans: readonly ProjectionPlanSummary[];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  if (typeof value === "string" && value !== "") {
    return value;
  }
  return null;
}

function readNumberField(record: Readonly<Record<string, unknown>>, key: string): number {
  const value = record[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return ZERO;
}

function buildPlanSummary(raw: Readonly<Record<string, unknown>>, slug: string, title: string): ProjectionPlanSummary {
  return {
    feature: readStringField(raw, "feature") ?? slug,
    openDecisions: readNumberField(raw, "openDecisions"),
    publishState: readStringField(raw, "publishState") ?? "draft",
    slug,
    title,
    totalDecisions: readNumberField(raw, "totalDecisions"),
  };
}

function parsePlanSummary(raw: unknown): ProjectionPlanSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  const slug = readStringField(raw, "id");
  const title = readStringField(raw, "title");
  if (slug === null || title === null) {
    return null;
  }
  return buildPlanSummary(raw, slug, title);
}

function parseProjectionsItems(raw: unknown): readonly ProjectionPlanSummary[] | null {
  if (!isRecord(raw) || !Array.isArray(raw["items"])) {
    return null;
  }
  const plans: ProjectionPlanSummary[] = [];
  for (const item of raw["items"]) {
    const parsed = parsePlanSummary(item);
    if (parsed !== null) {
      plans.push(parsed);
    }
  }
  return plans;
}

async function fetchProjectionsIndex(fetchFn: typeof fetch = fetch): Promise<ProjectionsIndexState> {
  try {
    const res = await fetchFn("/api/plans/index");
    if (!res.ok) {
      return { available: false, plans: [] };
    }
    const parsed = parseProjectionsItems(await res.json());
    if (parsed === null) {
      return { available: false, plans: [] };
    }
    return { available: true, plans: parsed };
  } catch {
    return { available: false, plans: [] };
  }
}

function matchPlanForCard(cardTitle: string, plans: readonly ProjectionPlanSummary[]): ProjectionPlanSummary | null {
  const normalized = cardTitle.toLowerCase();
  for (const plan of plans) {
    if (normalized.includes(plan.slug.toLowerCase()) || normalized.includes(plan.feature.toLowerCase())) {
      return plan;
    }
  }
  return null;
}

function projectionViewUrl(planSlug: string | null): string {
  if (planSlug === null || planSlug === "") {
    return "/projections";
  }
  return `/projections?plan=${encodeURIComponent(planSlug)}`;
}

export { fetchProjectionsIndex, matchPlanForCard, projectionViewUrl };
export type { ProjectionPlanSummary, ProjectionsIndexState };
