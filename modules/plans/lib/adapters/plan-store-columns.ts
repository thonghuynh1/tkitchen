import type { DatabaseSync, StatementSync } from "node:sqlite";

const ZERO = 0;

type Row = Readonly<Record<string, unknown>>;

const STATEMENT_CACHE = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

function prepareStatement(db: DatabaseSync, sql: string): StatementSync {
  let cache = STATEMENT_CACHE.get(db);
  if (!cache) {
    cache = new Map();
    STATEMENT_CACHE.set(db, cache);
  }
  const existing = cache.get(sql);
  if (existing) {
    return existing;
  }
  const statement = db.prepare(sql);
  cache.set(sql, statement);
  return statement;
}

function rowsOf(value: unknown): Row[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is Row => typeof item === "object" && item !== null);
  }
  return [];
}

function firstRow(value: unknown): Row | null {
  const rows = rowsOf(value);
  if (rows.length === ZERO) {
    return null;
  }
  return rows[ZERO] ?? null;
}

function textCol(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== "string") {
    throw new TypeError(`column ${name} is not text`);
  }
  return value;
}

function nullableTextCol(row: Row, name: string): string | null {
  const value = row[name];
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError(`column ${name} is not text or null`);
  }
  return value;
}

function intCol(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== "number") {
    throw new TypeError(`column ${name} is not a number`);
  }
  return value;
}

function nullableIntCol(row: Row, name: string): number | null {
  const value = row[name];
  if (value === null) {
    return null;
  }
  if (typeof value !== "number") {
    throw new TypeError(`column ${name} is not a number or null`);
  }
  return value;
}

export { firstRow, intCol, nullableIntCol, nullableTextCol, prepareStatement, rowsOf, textCol };
export type { Row };
