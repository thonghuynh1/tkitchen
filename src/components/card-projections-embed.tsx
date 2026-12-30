import type { ProjectionPlanSummary, ProjectionsIndexState } from "@/lib/projections-link";
import { fetchProjectionsIndex, projectionViewUrl } from "@/lib/projections-link";
import { useEffect, useState } from "react";
import { Select } from "tstack-ui-kit";
import type { SelectItemOption } from "tstack-ui-kit";

const FIRST = 0;
const EMPTY = 0;

interface CardProjectionsEmbedProps {
  readonly matchedPlan: ProjectionPlanSummary | null;
  readonly plans: readonly ProjectionPlanSummary[];
}

function resolveInitialSlug(
  matchedPlan: ProjectionPlanSummary | null,
  plans: readonly ProjectionPlanSummary[],
): string {
  if (matchedPlan !== null) {
    return matchedPlan.slug;
  }
  const first = plans[FIRST];
  if (first) {
    return first.slug;
  }
  return "";
}

function resolveEffectiveSlug(selectedSlug: string): string | null {
  if (selectedSlug === "") {
    return null;
  }
  return selectedSlug;
}

function projectionsBadgeCount(projections: ProjectionsIndexState): number | null {
  if (projections.available) {
    return projections.plans.length;
  }
  return null;
}

function startDetached(task: () => Promise<void>): void {
  const promise = task();
  if (typeof promise.then !== "function") {
    throw new TypeError("Expected promise");
  }
}

function useProjectionsIndex(boardActive: boolean): ProjectionsIndexState {
  const [state, setState] = useState<ProjectionsIndexState>({ available: false, plans: [] });
  useEffect((): (() => void) => {
    let cancelled = false;
    async function load(): Promise<void> {
      if (!boardActive) {
        return;
      }
      const outcome = await fetchProjectionsIndex();
      if (!cancelled) {
        setState(outcome);
      }
    }
    startDetached(load);
    return (): void => {
      cancelled = true;
    };
  }, [boardActive]);
  return state;
}

function toSelectOption(plan: ProjectionPlanSummary): SelectItemOption {
  return {
    label: `${plan.title} (${String(plan.openDecisions)} open)`,
    value: plan.slug,
  };
}

function PlanSelector({
  plans,
  selectedSlug,
  onSelect,
}: {
  readonly onSelect: (slug: string) => void;
  readonly plans: readonly ProjectionPlanSummary[];
  readonly selectedSlug: string;
}): React.JSX.Element {
  if (plans.length === EMPTY) {
    return <span className="text-muted-foreground">No plans published yet</span>;
  }
  return (
    <Select
      aria-label="Select projection plan"
      className="h-7 w-auto min-w-48 px-2 py-1 text-xs"
      items={plans.map((plan) => toSelectOption(plan))}
      onValueChange={onSelect}
      value={selectedSlug}
    />
  );
}

function CardProjectionsEmbed({ matchedPlan, plans }: CardProjectionsEmbedProps): React.JSX.Element {
  const [selectedSlug, setSelectedSlug] = useState(resolveInitialSlug(matchedPlan, plans));
  const src = projectionViewUrl(resolveEffectiveSlug(selectedSlug));

  return (
    <div data-testid="card-projections-view" className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">Projection plan:</span>
          <PlanSelector plans={plans} selectedSlug={selectedSlug} onSelect={setSelectedSlug} />
        </div>
        <a href={src} className="text-xs font-medium text-primary hover:underline">
          Open full view
        </a>
      </div>
      <iframe
        title="Code Viewer Projections"
        data-testid="card-projections-frame"
        src={src}
        className="h-[640px] w-full rounded-md border bg-background"
      />
    </div>
  );
}

export { CardProjectionsEmbed, projectionsBadgeCount, useProjectionsIndex };
