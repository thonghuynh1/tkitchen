/* oxlint-disable tkitchen/no-comments -- export contract limits */
/*
 * Stated limit: a store replaced by one identical up to the cursor is not
 * detected as a reset; harmless because aiNho dedupes by (machine, id).
 */
import type { BaseMovedMeta, GitTrigger } from "../../triggers/index.ts";

export interface ExportRow {
  seq: number;
  trigger: GitTrigger;
}

export interface ExportReadPort {
  eventIdAtSeq(seq: number): string | undefined;
  rowsAfter(seq: number): ExportRow[];
}

export type ExportLine =
  | { type: "header"; schema: "tkitchen.export/1"; machine: string; reset: boolean }
  | {
      type: "event";
      seq: number;
      id: string;
      source: string;
      threads: string[];
      actor: string;
      human: boolean;
      addressed: string | null;
      at: string;
      text: string | null;
      channel: string | null;
      url: string | null;
      machine: string;
      meta: BaseMovedMeta;
    }
  | { type: "end"; cursor: string; events: number };

export class InvalidCursorError extends Error {
  constructor() {
    super("invalid cursor");
    this.name = "InvalidCursorError";
  }
}

interface Cursor {
  s: number;
  id: string | null;
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;
const CURSOR_KEY_COUNT = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const ASCII_LIMIT = 0x80;
const TWO_BYTE_LIMIT = 0x800;
const THREE_BYTE_LIMIT = 0x10000;
const TWO_BYTE_PREFIX = 0xc0;
const THREE_BYTE_PREFIX = 0xe0;
const FOUR_BYTE_PREFIX = 0xf0;
const CONTINUATION_PREFIX = 0x80;
const CONTINUATION_MASK = 0xc0;
const DATA_MASK = 0x3f;
const TWO_BYTE_DATA_MASK = 0x1f;
const THREE_BYTE_DATA_MASK = 0x0f;
const FOUR_BYTE_DATA_MASK = 0x07;
const TWO_BYTE_MASK = 0xe0;
const THREE_BYTE_MASK = 0xf0;
const FOUR_BYTE_MASK = 0xf8;
const SHIFT_6 = 6;
const SHIFT_12 = 12;
const SHIFT_18 = 18;
const EXTRA_TWO = 2;
const EXTRA_THREE = 3;
const TRIO = 3;
const SHIFT_2 = 2;
const SHIFT_4 = 4;
const LOW_TWO_BITS = 0x03;
const LOW_FOUR_BITS = 0x0f;
const BITS_PER_BYTE = 8;
const BYTE_MASK = 0xff;

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < ASCII_LIMIT) bytes.push(cp);
    else if (cp < TWO_BYTE_LIMIT) bytes.push(TWO_BYTE_PREFIX | (cp >> SHIFT_6), CONTINUATION_PREFIX | (cp & DATA_MASK));
    else if (cp < THREE_BYTE_LIMIT) {
      bytes.push(
        THREE_BYTE_PREFIX | (cp >> SHIFT_12),
        CONTINUATION_PREFIX | ((cp >> SHIFT_6) & DATA_MASK),
        CONTINUATION_PREFIX | (cp & DATA_MASK),
      );
    } else {
      bytes.push(
        FOUR_BYTE_PREFIX | (cp >> SHIFT_18),
        CONTINUATION_PREFIX | ((cp >> SHIFT_12) & DATA_MASK),
        CONTINUATION_PREFIX | ((cp >> SHIFT_6) & DATA_MASK),
        CONTINUATION_PREFIX | (cp & DATA_MASK),
      );
    }
  }
  return bytes;
}

function utf8Text(bytes: number[]): string {
  let text = "";
  let i = 0;
  while (i < bytes.length) {
    const first = bytes[i] ?? 0;
    let cp = 0;
    let extra = 0;
    if (first < ASCII_LIMIT) {
      cp = first;
      extra = 0;
    } else if ((first & TWO_BYTE_MASK) === TWO_BYTE_PREFIX) {
      cp = first & TWO_BYTE_DATA_MASK;
      extra = 1;
    } else if ((first & THREE_BYTE_MASK) === THREE_BYTE_PREFIX) {
      cp = first & THREE_BYTE_DATA_MASK;
      extra = EXTRA_TWO;
    } else if ((first & FOUR_BYTE_MASK) === FOUR_BYTE_PREFIX) {
      cp = first & FOUR_BYTE_DATA_MASK;
      extra = EXTRA_THREE;
    } else throw new InvalidCursorError();
    if (i + extra >= bytes.length) throw new InvalidCursorError();
    for (let k = 1; k <= extra; k += 1) {
      const cont = bytes[i + k] ?? 0;
      if ((cont & CONTINUATION_MASK) !== CONTINUATION_PREFIX) throw new InvalidCursorError();
      cp = (cp << SHIFT_6) | (cont & DATA_MASK);
    }
    text += String.fromCodePoint(cp);
    i += extra + 1;
  }
  return text;
}

function encodeBase64Url(text: string): string {
  const bytes = utf8Bytes(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += TRIO) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + EXTRA_TWO];
    out += BASE64_ALPHABET[a >> SHIFT_2] ?? "";
    out += BASE64_ALPHABET[((a & LOW_TWO_BITS) << SHIFT_4) | ((b ?? 0) >> SHIFT_4)] ?? "";
    if (b !== undefined) out += BASE64_ALPHABET[((b & LOW_FOUR_BITS) << SHIFT_2) | ((c ?? 0) >> SHIFT_6)] ?? "";
    if (c !== undefined) out += BASE64_ALPHABET[c & DATA_MASK] ?? "";
  }
  return out;
}

function decodeBase64Url(input: string): string {
  const clean = input.replace(/=+$/, "");
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    const value = BASE64_ALPHABET.indexOf(ch);
    if (value === -1) throw new InvalidCursorError();
    acc = (acc << SHIFT_6) | value;
    bits += SHIFT_6;
    if (bits >= BITS_PER_BYTE) {
      bits -= BITS_PER_BYTE;
      bytes.push((acc >> bits) & BYTE_MASK);
    }
  }
  return utf8Text(bytes);
}

function decodeCursor(input: string): Cursor {
  if (!BASE64URL_PATTERN.test(input)) throw new InvalidCursorError();
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeBase64Url(input));
  } catch {
    throw new InvalidCursorError();
  }
  if (!isRecord(parsed)) throw new InvalidCursorError();
  const keys = Object.keys(parsed);
  if (keys.length !== CURSOR_KEY_COUNT || !("s" in parsed) || !("id" in parsed)) throw new InvalidCursorError();
  const s = parsed["s"];
  const id = parsed["id"];
  if (typeof s !== "number" || !Number.isSafeInteger(s) || s < 0) throw new InvalidCursorError();
  if (!(typeof id === "string" || id === null)) throw new InvalidCursorError();
  if ((s === 0) !== (id === null)) throw new InvalidCursorError();
  return { s, id };
}

function encodeCursor(cursor: Cursor): string {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function exportLines(
  port: ExportReadPort,
  input: { machine: string; after?: string | undefined },
): ExportLine[] {
  let reset = false;
  let afterSeq = 0;
  let prior: Cursor = { s: 0, id: null };
  if (input.after !== undefined) {
    prior = decodeCursor(input.after);
    if (prior.s === 0) {
      afterSeq = 0;
    } else if (port.eventIdAtSeq(prior.s) === prior.id) {
      afterSeq = prior.s;
    } else {
      reset = true;
      afterSeq = 0;
    }
  }
  const rows = port.rowsAfter(afterSeq);
  const lines: ExportLine[] = [{ type: "header", schema: "tkitchen.export/1", machine: input.machine, reset }];
  let last: Cursor = reset ? { s: 0, id: null } : prior;
  for (const row of rows) {
    const t = row.trigger;
    lines.push({
      type: "event",
      seq: row.seq,
      id: t.id,
      source: t.source,
      threads: [...t.threads],
      actor: t.actor,
      human: t.human,
      addressed: t.addressed,
      at: t.at,
      text: t.text,
      channel: t.channel,
      url: t.url,
      machine: t.machine,
      meta: { ...t.meta },
    });
    last = { s: row.seq, id: t.id };
  }
  lines.push({ type: "end", cursor: encodeCursor(last), events: rows.length });
  return lines;
}

export function serializeExportLines(lines: readonly ExportLine[]): string[] {
  return lines.map((line) => JSON.stringify(line));
}
