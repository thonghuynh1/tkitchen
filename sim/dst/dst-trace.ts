declare const ticketBrand: unique symbol;

type TicketId = string & { readonly [ticketBrand]: "TicketId" };
type TicketPhase = "open" | "effect" | "close";

interface EffectLog {
  readonly record: (effect: string) => void;
  readonly take: () => readonly string[];
}

interface CloseTicketOptions {
  readonly action?: string | null;
  readonly effects?: readonly string[];
}

interface TraceEntry {
  readonly action: string | null;
  readonly effects?: readonly string[];
  readonly state?: unknown;
  readonly stutter?: true;
  readonly ticketId?: TicketId;
  readonly ticketPhase?: TicketPhase;
}

const EMPTY = 0;

function isTicketId(value: string): value is TicketId {
  return value.trim().length > EMPTY;
}

function createTicketId(value: string): TicketId {
  if (!isTicketId(value)) {
    throw new Error("A ticket ID must be non-empty.");
  }
  return value;
}

function createEffectLog(): EffectLog {
  let pending: string[] = [];
  function record(effect: string): void {
    pending.push(effect);
  }
  function take(): readonly string[] {
    const drained = pending;
    pending = [];
    return drained;
  }
  return { record, take };
}

function openTicketTrace(ticketId: TicketId, action: string, effects?: readonly string[]): TraceEntry {
  if (effects) {
    return { action, effects, ticketId, ticketPhase: "open" };
  }
  return { action, ticketId, ticketPhase: "open" };
}

function recordTicketEffectTrace(ticketId: TicketId, effects: readonly string[]): TraceEntry {
  return { action: null, effects, ticketId, ticketPhase: "effect" };
}

function closeTicketTrace(ticketId: TicketId, state: unknown, options: CloseTicketOptions = {}): TraceEntry {
  const action = options.action ?? null;
  if (options.effects) {
    return { action, effects: options.effects, state, ticketId, ticketPhase: "close" };
  }
  return { action, state, ticketId, ticketPhase: "close" };
}

export type { CloseTicketOptions, EffectLog, TicketId, TraceEntry };
export { closeTicketTrace, createEffectLog, createTicketId, openTicketTrace, recordTicketEffectTrace };
