const { env } = process.getBuiltinModule("node:process");

const DEEP_PROFILE = "deep";
const SMOKE_PROFILE = "smoke";
const RADIX = 10;
const MIN_SEEDS = 1;
const SMOKE_CAP = 10;
const SMOKE_DIVISOR = 6;

function parseSeedOverride(): number | null {
  const raw = (env["DST_SEEDS"] ?? "").trim();
  if (!/^[0-9]+$/u.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, RADIX);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_SEEDS) {
    return null;
  }
  return parsed;
}

function activeProfile(): string {
  return env["DST_PROFILE"] ?? env["HEGEL_DEFAULT_PROFILE"] ?? "";
}

function profileSeedCount(fast: number, deep: number): number {
  const explicit = parseSeedOverride();
  if (explicit !== null) {
    return explicit;
  }
  const profile = activeProfile();
  if (profile === DEEP_PROFILE) {
    return deep;
  }
  if (profile === SMOKE_PROFILE) {
    return Math.max(MIN_SEEDS, Math.min(SMOKE_CAP, Math.ceil(fast / SMOKE_DIVISOR)));
  }
  return fast;
}

export { profileSeedCount };
