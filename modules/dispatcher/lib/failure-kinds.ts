type FailureKind = "setup" | "other";

const SETUP_PATTERNS: readonly RegExp[] = [
  /\b401\b|unauthorized|not logged in|please log in|authentication required|auth(?:entication)? failed|invalid api key|no api key found|use \/login|login required|expired token/iu,
  /out\s+of\s+(?:quota|credits)|quota\s+(?:exceeded|exhausted|reached)|exceeded\s+(?:your\s+)?(?:current\s+)?quota|usage\s+limit\s+(?:reached|exceeded)|(?:reached|hit)\s+(?:your\s+|the\s+)?usage\s+limit|insufficient\s+credits?|credits\s+(?:are\s+)?(?:exhausted|depleted)|billing|payment required|plan required|subscription|insufficient_quota/iu,
  /\b429\b|rate[\s-]+limit(?:ed|\s+exceeded|\s+reached)?|too\s+many\s+requests|resource[\s_-]+exhausted/iu,
  /model\s+["'`]?[^\n"'`]+["'`]?\s+not\s+(?:found|available)|unknown\s+model|unsupported\s+model|invalid\s+model|model\s+not\s+available|model\s+selection\s+not\s+supported/iu,
  /\bpi\b.*not found|command not found|not recognized as (?:an internal|the name of a cmdlet)|spawn\s+\S+\s+enoent|executable.*not found|binary.*not found|program.*not found|not installed/iu,
];

function classifyFailure(text: string | null | undefined): FailureKind {
  if (typeof text !== "string" || text.trim() === "") {
    return "other";
  }
  for (const pattern of SETUP_PATTERNS) {
    if (pattern.test(text)) {
      return "setup";
    }
  }
  return "other";
}

export { classifyFailure };
export type { FailureKind };
