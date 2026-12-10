const RADIX = 10;
const ZERO = 0;
const MIN_POSITIVE = 1;
const NOT_FOUND = -1;

type Fields = Readonly<Record<string, unknown>>;
type StructuredFlagKind = "addressed" | "finding" | "ignored";

function intOf(raw: string): number | null {
  const parsed = Number.parseInt(raw, RADIX);
  if (!Number.isInteger(parsed) || String(parsed) !== raw) {
    return null;
  }
  return parsed;
}

function listOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return [];
}

function positiveInt(raw: string): number | null {
  const value = intOf(raw);
  if (value === null || value < MIN_POSITIVE) {
    return null;
  }
  return value;
}

function parseFindingRef(raw: string): { readonly number: number; readonly rev: number } | null {
  const dot = raw.indexOf(".");
  if (dot <= ZERO) {
    return null;
  }
  const rev = positiveInt(raw.slice(ZERO, dot));
  const number = positiveInt(raw.slice(dot + MIN_POSITIVE));
  if (rev === null || number === null) {
    return null;
  }
  return { number, rev };
}

function parseFindingFlag(raw: string): { readonly level: "blocker" | "warning"; readonly text: string } | null {
  const colon = raw.indexOf(":");
  if (colon === NOT_FOUND) {
    return null;
  }
  const level = raw.slice(ZERO, colon);
  const text = raw.slice(colon + MIN_POSITIVE);
  if ((level !== "blocker" && level !== "warning") || text.trim() === "") {
    return null;
  }
  return { level, text };
}

function parseIgnoredFlag(
  raw: string,
): { readonly ignoredReason: string; readonly number: number; readonly rev: number } | null {
  const colon = raw.indexOf(":");
  if (colon === NOT_FOUND) {
    return null;
  }
  const ref = parseFindingRef(raw.slice(ZERO, colon));
  const ignoredReason = raw.slice(colon + MIN_POSITIVE);
  if (ref === null || ignoredReason.trim() === "") {
    return null;
  }
  return { ...ref, ignoredReason };
}

function appendItem(fields: Fields, key: string, item: unknown): Fields {
  return { ...fields, [key]: [...listOf(fields[key]), item] };
}

function assignFinding(fields: Fields, field: string, raw: string): Fields | string {
  const parsed = parseFindingFlag(raw);
  if (parsed === null) {
    return '--finding needs blocker:"<text>" or warning:"<text>"';
  }
  return appendItem(fields, field, parsed);
}

function assignAddressed(fields: Fields, field: string, raw: string): Fields | string {
  const ref = parseFindingRef(raw);
  if (ref === null) {
    return "--addressed needs <rev>.<number>";
  }
  return appendItem(fields, field, { ...ref, addressed: true });
}

function assignIgnored(fields: Fields, field: string, raw: string): Fields | string {
  const parsed = parseIgnoredFlag(raw);
  if (parsed === null) {
    return '--ignored needs <rev>.<number>:"<reason>"';
  }
  return appendItem(fields, field, parsed);
}

function assignStructured(
  fields: Fields,
  flag: { readonly field: string; readonly kind: StructuredFlagKind },
  raw: string,
): Fields | string {
  if (flag.kind === "finding") {
    return assignFinding(fields, flag.field, raw);
  }
  if (flag.kind === "addressed") {
    return assignAddressed(fields, flag.field, raw);
  }
  return assignIgnored(fields, flag.field, raw);
}

export { appendItem, assignStructured, intOf };
export type { StructuredFlagKind };
