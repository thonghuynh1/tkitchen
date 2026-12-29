import type { StampKind } from "./sim-stamp.ts";

interface ScopeOptions {
  readonly baseRef?: string;
  readonly dryRun?: boolean;
  readonly forceFull?: boolean;
  readonly kind?: StampKind;
  readonly noCache?: boolean;
  readonly passthrough?: readonly string[];
}

const ZERO = 0;
const ONE = 1;

function readBaseFlag(flags: readonly string[]): string {
  const index = flags.indexOf("--base");
  if (index < ZERO) {
    return "";
  }
  const value = flags[index + ONE] ?? "";
  if (value === "") {
    throw new Error("--base expects a ref");
  }
  return value;
}

function parseScopeKind(flags: readonly string[]): StampKind {
  if (flags.includes("--sim")) {
    return "sim";
  }
  return "unit";
}

function parseScopeArgs(argv: readonly string[]): ScopeOptions {
  const sep = argv.indexOf("--");
  let flags: readonly string[] = argv;
  let passthrough: readonly string[] = [];
  if (sep >= ZERO) {
    flags = argv.slice(ZERO, sep);
    passthrough = argv.slice(sep + ONE);
  }
  const base: ScopeOptions = {
    baseRef: readBaseFlag(flags),
    dryRun: flags.includes("--dry-run"),
    forceFull: flags.includes("--full"),
    kind: parseScopeKind(flags),
    passthrough,
  };
  if (flags.includes("--no-cache")) {
    return { ...base, noCache: true };
  }
  return base;
}

export { parseScopeArgs };
export type { ScopeOptions };
