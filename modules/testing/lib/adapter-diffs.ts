type CapabilityStatus = "fail" | "pass";
type DiffViolationKind = "STALE_DIFF" | "UNDOCUMENTED_DIFF";

interface CapabilityObservation {
  readonly capability: string;
  readonly status: CapabilityStatus;
}

interface DiffViolation {
  readonly adapter: string;
  readonly capability: string;
  readonly detail: string;
  readonly kind: DiffViolationKind;
}

interface AdapterConformanceInput {
  readonly adapter: string;
  readonly declaredDiffs: Readonly<Record<string, string>>;
  readonly observations: readonly CapabilityObservation[];
}

function checkFailedObservation(adapter: string, capability: string, reason: string): readonly DiffViolation[] {
  if (reason !== "") {
    return [];
  }
  return [
    {
      adapter,
      capability,
      detail: `adapter "${adapter}" failed "${capability}" without a declared difference entry`,
      kind: "UNDOCUMENTED_DIFF",
    },
  ];
}

function checkPassedObservation(adapter: string, capability: string, reason: string): readonly DiffViolation[] {
  if (reason === "") {
    return [];
  }
  return [
    {
      adapter,
      capability,
      detail: `adapter "${adapter}" now passes "${capability}"; remove stale diff ("${reason}")`,
      kind: "STALE_DIFF",
    },
  ];
}

function checkObservation(
  adapter: string,
  obs: CapabilityObservation,
  declaredDiffs: Readonly<Record<string, string>>,
): readonly DiffViolation[] {
  const reason = declaredDiffs[obs.capability] ?? "";
  if (obs.status === "fail") {
    return checkFailedObservation(adapter, obs.capability, reason);
  }
  return checkPassedObservation(adapter, obs.capability, reason);
}

function checkUnknownDeclaredDiffs(
  adapter: string,
  observedCapabilities: ReadonlySet<string>,
  declaredDiffs: Readonly<Record<string, string>>,
): readonly DiffViolation[] {
  return Object.keys(declaredDiffs)
    .filter((capability) => !observedCapabilities.has(capability))
    .map((capability) => ({
      adapter,
      capability,
      detail: `adapter "${adapter}" declares diff for unknown capability "${capability}"`,
      kind: "STALE_DIFF" as const,
    }));
}

function verifyAdapterConformance(input: AdapterConformanceInput): readonly DiffViolation[] {
  const observed = new Set(input.observations.map((item) => item.capability));
  const observationViolations = input.observations.flatMap((item) =>
    checkObservation(input.adapter, item, input.declaredDiffs),
  );
  const unknownViolations = checkUnknownDeclaredDiffs(input.adapter, observed, input.declaredDiffs);
  return [...observationViolations, ...unknownViolations];
}

export type { AdapterConformanceInput, CapabilityObservation, CapabilityStatus, DiffViolation, DiffViolationKind };
export { verifyAdapterConformance };
