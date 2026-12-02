import { ProcessCrash } from "../../platform/index.ts";
import type { Clock, Scheduler } from "../../platform/index.ts";
import type { KitchenInbox, LetterStatus, WaiterLetter, WaiterMailbox } from "./contract.ts";
import { waiterPing, waiterPingId } from "./ping.ts";

export interface DelivererDeps {
  mailbox: WaiterMailbox;
  inbox: KitchenInbox;
  clock: Clock;
  scheduler: Scheduler;
  machine: string;
  backoffMs?: readonly number[];
  maxTries?: number;
  onChange?: (letter: WaiterLetter, status: LetterStatus) => void;
}

const DEFAULT_MAX_TRIES = 5;
const BACKOFF_FIRST_MS = 1000;
const BACKOFF_SECOND_MS = 2000;
const BACKOFF_THIRD_MS = 4000;
const BACKOFF_FOURTH_MS = 8000;
const DEFAULT_BACKOFF_MS: readonly number[] = [
  BACKOFF_FIRST_MS,
  BACKOFF_SECOND_MS,
  BACKOFF_THIRD_MS,
  BACKOFF_FOURTH_MS,
];

export class Deliverer {
  private readonly mailbox: WaiterMailbox;
  private readonly inbox: KitchenInbox;
  private readonly clock: Clock;
  private readonly scheduler: Scheduler;
  private readonly machine: string;
  private readonly backoffMs: readonly number[];
  private readonly onChange: ((letter: WaiterLetter, status: LetterStatus) => void) | undefined;
  private readonly maxTries: number;
  private running = false;
  private again = false;
  private armedForMs: number | null = null;
  private stopped = false;

  constructor(deps: DelivererDeps) {
    this.mailbox = deps.mailbox;
    this.inbox = deps.inbox;
    this.clock = deps.clock;
    this.scheduler = deps.scheduler;
    this.machine = deps.machine;
    this.backoffMs = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.maxTries = deps.maxTries ?? DEFAULT_MAX_TRIES;
    this.onChange = deps.onChange;
  }

  wake(): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        this.runDue();
      } while (this.again);
      this.scheduleNext();
    } catch (error) {
      if (!(error instanceof ProcessCrash)) throw error;
      this.stop();
    } finally {
      this.running = false;
    }
  }

  stop(): void {
    this.stopped = true;
    this.armedForMs = null;
  }

  private scheduleNext(): void {
    let next: Date | null;
    try {
      next = this.mailbox.nextPendingDueAt();
    } catch {
      return;
    }
    if (next === null) {
      this.armedForMs = null;
      return;
    }
    const dueMs = next.getTime();
    if (this.armedForMs === dueMs) return;
    this.armedForMs = dueMs;
    const delay = Math.max(0, dueMs - this.clock.now().getTime());
    void this.scheduler.sleep(delay).then(() => {
      if (this.armedForMs === dueMs) this.armedForMs = null;
      this.wake();
    });
  }

  private runDue(): void {
    const letters = this.mailbox.dueLetters(this.clock.now());
    for (const letter of letters) {
      try {
        this.inbox.insertTrigger(waiterPing(letter, this.machine));
        const deliveredAt = this.clock.now();
        this.mailbox.markDelivered(letter.entryId, deliveredAt);
        this.onChange?.({ ...letter, status: "delivered" }, "delivered");
      } catch (error) {
        if (error instanceof ProcessCrash) throw error;
        const attempts = letter.attempts + 1;
        const index = Math.min(attempts - 1, this.backoffMs.length - 1);
        const delay = this.backoffMs[index] ?? 0;
        const dueAt = new Date(this.clock.now().getTime() + delay);
        if (attempts >= this.maxTries) {
          let kitchenHas: boolean;
          try {
            kitchenHas = this.inbox.hasTrigger(waiterPingId(letter.cardId, letter.entryId));
          } catch {
            try {
              this.mailbox.recordFailure(letter.entryId, attempts, dueAt);
            } catch {
              return;
            }
            this.onChange?.({ ...letter, attempts, dueAt: dueAt.toISOString() }, "pending");
            continue;
          }
          try {
            this.mailbox.recordFailure(letter.entryId, attempts, this.clock.now());
            if (kitchenHas) {
              this.mailbox.markDelivered(letter.entryId, this.clock.now());
            } else {
              this.mailbox.markFailed(letter.entryId);
            }
          } catch {
            return;
          }
          if (kitchenHas) this.onChange?.({ ...letter, attempts, status: "delivered" }, "delivered");
          else this.onChange?.({ ...letter, attempts, status: "failed" }, "failed");
          continue;
        }
        try {
          this.mailbox.recordFailure(letter.entryId, attempts, dueAt);
        } catch {
          return;
        }
        this.onChange?.({ ...letter, attempts, dueAt: dueAt.toISOString() }, "pending");
      }
    }
  }
}
