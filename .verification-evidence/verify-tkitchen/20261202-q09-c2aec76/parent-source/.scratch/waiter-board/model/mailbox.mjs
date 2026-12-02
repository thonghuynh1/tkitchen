// Ticket 02 — @waiter reaches the owner's machine.
// Kept apart from model.mjs so slice 1's DST trace conformance stays untouched.
// One @waiter chat entry; the board's mailbox (D19) hands it to kitchen.db.
const GIVE_UP = 2;

export default {
  name: "waiter-board-ticket-02-mailbox",
  description:
    "Bounded model of one @waiter chat entry: saved with its mailbox letter in one board.db transaction, delivered to kitchen.db by a deliverer woken on save, on board start, and by a retry timer; board crashes and kitchen.db locks",
  bounds: { maxStates: 8000, maxDepth: 24, maxGraphStates: 200 },

  init: () => ({
    entries: 0, // chat entries the board saved for this one Send (browser may POST twice)
    resends: 0,
    entry: "none", // "none" | "saved"   (the @waiter chat entry in board.db)
    letter: "none", // "none" | "pending" | "delivered" | "failed"   (waiter mailbox row in board.db)
    triggerRows: 0, // rows in kitchen.db event table for this entry (INSERT OR IGNORE on a fixed id)
    boardUp: true,
    awake: false, // deliverer has a reason to run: wake() on save, wake() on start, or an armed retry timer
    inserted: false, // in-memory: this attempt wrote kitchen.db but has not marked the letter yet
    kitchenLocked: false,
    crashes: 0,
    attempts: 0,
    retries: 0, // failed tries; GIVE_UP stands in for D23 5 tries
    locks: 0,
  }),

  actions: {
    memberPostsWaiter: {
      label: "member posts @waiter: chat entry + mailbox letter in one board.db transaction, then wake()",
      guard: (s) => s.boardUp && s.entry === "none",
      step: (s) => ({ ...s, entries: 1, entry: "saved", letter: "pending", awake: true }),
    },
    browserResendsPost: {
      label: "reply lost; browser sends the same POST again with the same Order slip (D20): server returns the saved entry",
      guard: (s) => s.boardUp && s.entry === "saved" && s.resends < 1,
      step: (s) => ({ ...s, resends: s.resends + 1 }),
    },
    deliverInsert: {
      label: "deliverer writes the Trigger to kitchen.db (INSERT OR IGNORE, fixed id)",
      guard: (s) => s.boardUp && s.awake && s.letter === "pending" && !s.inserted && !s.kitchenLocked,
      step: (s) => ({ ...s, triggerRows: s.triggerRows === 0 ? 1 : s.triggerRows, inserted: true }),
    },
    deliverMark: {
      label: "deliverer marks the letter delivered in board.db",
      guard: (s) => s.boardUp && s.inserted,
      step: (s) => ({ ...s, letter: "delivered", inserted: false, awake: false }),
    },
    deliverFails: {
      label: "kitchen.db is locked: attempts + 1; arm one retry timer, or give up after GIVE_UP tries (D23)",
      guard: (s) => s.boardUp && s.awake && s.letter === "pending" && !s.inserted && s.kitchenLocked,
      step: (s) => {
        if (s.attempts + 1 < GIVE_UP) return { ...s, attempts: s.attempts + 1, awake: true };
        // D24 A: before giving up, read kitchen.db (WAL reads pass a write lock): is event <id> there?
        if (s.triggerRows === 1) return { ...s, attempts: s.attempts + 1, letter: "delivered", awake: false };
        return { ...s, attempts: s.attempts + 1, letter: "failed", awake: false };
      },
    },
    memberRetries: {
      label: "a member clicks Retry on a not-delivered ping (D24 B): same letter back to pending, same Trigger id",
      guard: (s) => s.boardUp && s.letter === "failed" && s.retries < 1,
      step: (s) => ({ ...s, letter: "pending", attempts: 0, awake: true, retries: s.retries + 1 }),
    },
    kitchenLocks: {
      label: "serve holds a write lock on kitchen.db",
      guard: (s) => !s.kitchenLocked && s.locks < 2,
      step: (s) => ({ ...s, kitchenLocked: true, locks: s.locks + 1 }),
    },
    kitchenUnlocks: {
      label: "serve releases kitchen.db",
      guard: (s) => s.kitchenLocked,
      step: (s) => ({ ...s, kitchenLocked: false }),
    },
    boardCrashes: {
      label: "board process dies (in-memory wake, timers and in-flight attempt are lost)",
      guard: (s) => s.boardUp && s.crashes < 2,
      step: (s) => ({ ...s, boardUp: false, awake: false, inserted: false, crashes: s.crashes + 1 }),
    },
    boardStarts: {
      label: "board restarts and calls wake() once",
      guard: (s) => !s.boardUp,
      step: (s) => ({ ...s, boardUp: true, awake: true }),
    },
  },

  invariants: {
    "INV-005": {
      rule: "One @waiter chat entry makes at most one Trigger in kitchen.db, across retries and board crashes",
      harm: "The waiter answers the same ping twice",
      check: (s) => s.triggerRows <= 1,
    },
    "INV-006": {
      rule: "A saved @waiter chat entry always has its mailbox letter (both commit in one board.db transaction)",
      harm: "A crash between the two writes silently loses the ping",
      check: (s) => s.entry === "none" || s.letter !== "none",
    },
    "INV-008": {
      rule: "One Send (one Order slip) saves at most one chat entry, however many times the browser POSTs it",
      harm: "A Wi-Fi blip shows the message twice and pings the waiter twice",
      check: (s) => s.entries <= 1,
    },
    "INV-009": {
      rule: "A letter shown as not delivered has no Trigger in kitchen.db",
      harm: "The card says not delivered while the waiter will still act; a resend pings it twice",
      check: (s) => s.letter !== "failed" || s.triggerRows === 0,
    },
    "INV-007": {
      rule: "A letter is marked delivered only after kitchen.db holds its Trigger",
      harm: "The card says received but the kitchen never got the ping",
      check: (s) => s.letter !== "delivered" || s.triggerRows === 1,
    },
  },

    progress: {
    "PRG-002": {
      rule: "A pending letter always ends delivered or failed (never stuck pending) once the board runs",
      harm: "A ping sits in the mailbox forever after a crash or a lock",
      pending: (s) => s.letter === "pending",
      done: (s) => s.letter === "delivered" || s.letter === "failed",
    },
  },

  terminal: (s) => s.letter === "delivered" || s.letter === "failed",

  stateLabel: (s) =>
    `entry=${s.entry} letter=${s.letter} rows=${s.triggerRows} board=${s.boardUp ? "up" : "down"} awake=${s.awake ? "y" : "n"} kdb=${s.kitchenLocked ? "locked" : "ok"}`,
};
