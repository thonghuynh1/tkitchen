// Ticket 03 — the waiter reads and replies (the card's judge, reply-only).
// Two Waiter pings on one card. A ping "arrives" when the mailbox puts its Trigger in kitchen.db
// (mailbox.mjs proves that part: INV-005..INV-009); here arrivals happen at any moment, also while a
// judge session runs and around crashes. kitchen.db: hold, judge_session rows, ping_answer.
// board.db: waiter reply entries and the label projection. In memory: live sessions, wake, timers.
//
// Abstractions (kept on purpose; each has a test elsewhere):
// - decide carries exactly one move per ping (D45), so replies are counted per ping; the move
//   validation itself is a unit test (modules/judge/tests).
// - the per-card cap is a count of starts (CAP stands in for "10 per rolling hour").
// - graceful shutdown deletes judging rows like start recovery after a crash, so it is the crash path.
// - PRG-003 is "can still finish" (reachability), not "finishes on every schedule": a lost outbox
//   timer that a later crash would rescue is caught by the DST quiescence oracle, not here.
const PINGS = [0, 1];
const CAP = 2;
const MAX_CRASHES = 1;
const MAX_RETRIES = 1;

const final = (label) => label === "replied" || label === "not_answered";

export default {
  name: "waiter-board-ticket-03-judge",
  description:
    "Bounded model of the reply-only judge on one card: two pings arrive at any time; a router takes the per-card hold and the one host slot and judges every pending ping in one session; decide commits in kitchen.db behind a hold + running + deadline fence; replies post to board.db through an outbox with a retry timer; crash, deadline race, late decide, cap, Retry, archive",
  bounds: { maxStates: 400000, maxDepth: 50, maxGraphStates: 200 },

  init: () => ({
    up: true,
    awake: false, // router has a reason to drain (notify, start, session end, Retry)
    archived: false,
    arrived: [false, false], // Trigger in kitchen.db
    answer: ["none", "none"], // ping_answer: none | judging | judged | not_answered
    judgedEver: [false, false],
    judgedBy: [-1, -1],
    judgedTimes: [0, 0],
    replies: [0, 0], // waiter reply entries in board.db for the ping
    label: ["none", "none"], // board.db projection: none(received) | thinking | replied | not_answered
    hold: -1, // judge_hold token (= session id) or -1
    sessions: [], // { id, pings, status: running|applied|failed, live, late, expired, committedExpired, posted, suppressed }
    outboxDue: false, // the outbox has a reason to run now (after a commit, start, timer)
    timerArmed: false, // outbox retry timer (in memory)
    starts: 0,
    crashes: 0,
    retries: 0,
    waiterLetters: 0, // mailbox letters written for waiter-authored entries (must stay 0)
  }),

  actions: {
    pingArrives0: arrive(0),
    pingArrives1: arrive(1),
    routerStartsSession: {
      label: "router drain: card live, no hold, host slot free (no live session, D39), under the cap: take the hold, write judging, start one session with every pending ping",
      guard: (s) =>
        s.up && s.awake && !s.archived && s.hold === -1 && !anyLive(s) && eligible(s).length > 0 && s.starts < CAP,
      step: (s) => {
        const id = s.sessions.length;
        const pings = eligible(s);
        const answer = [...s.answer];
        const label = [...s.label];
        for (const i of pings) {
          answer[i] = "judging";
          label[i] = "thinking";
        }
        return {
          ...s,
          awake: false,
          hold: id,
          answer,
          label,
          starts: s.starts + 1,
          sessions: [
            ...s.sessions,
            { id, pings, status: "running", live: true, late: false, expired: false, committedExpired: false, posted: false, suppressed: false },
          ],
        };
      },
    },
    routerCapReached: {
      label: "router drain over the per-card cap: pending pings go not answered (waiter limit reached)",
      guard: (s) => s.up && s.awake && !s.archived && s.hold === -1 && eligible(s).length > 0 && s.starts >= CAP,
      step: (s) => {
        const answer = [...s.answer];
        const label = [...s.label];
        for (const i of eligible(s)) {
          answer[i] = "not_answered";
          label[i] = "not_answered";
        }
        return { ...s, awake: false, answer, label };
      },
    },
    routerIdle: {
      label: "router drain starts nothing (archived, nothing eligible, hold taken, or slot busy)",
      guard: (s) => s.up && s.awake && (s.archived || eligible(s).length === 0 || s.hold !== -1 || anyLive(s)),
      step: (s) => ({ ...s, awake: false }),
    },
    deadlinePasses: {
      label: "time passes the session's deadline_at (the router's timer has not fired yet)",
      guard: (s) => s.up && running(s) !== null && !running(s).expired,
      step: (s) => updateSession(s, running(s).id, { expired: true }),
    },
    judgeDecides: {
      label: "decide: one kitchen.db tx refuses a lost hold, a non-running row, or now > deadline_at; else applied, pings judged",
      guard: (s) => s.up && running(s) !== null,
      step: (s) => applyJudgment(s, running(s), true),
    },
    judgeFails: {
      label: "model or SDK error / no decide after the nudge: session failed, pings not answered, hold released, wake",
      guard: (s) => s.up && running(s) !== null,
      step: (s) => failSession(s, running(s), false),
    },
    deadlineFires: {
      label: "router deadline timer: mark failed + not answered first, release the card hold, abort without waiting; the host slot stays taken until the session is idle",
      guard: (s) => s.up && running(s) !== null && running(s).expired,
      step: (s) => failSession(s, running(s), true),
    },
    lateDecide: {
      label: "an aborted session's decide arrives late: applyJudgment refuses it; the session is idle afterwards",
      guard: (s) => s.up && s.sessions.some((x) => x.live && x.late),
      step: (s) => {
        const sess = s.sessions.find((x) => x.live && x.late);
        const after = applyJudgment(s, sess, true);
        return { ...updateSession(after, sess.id, { live: false }), awake: true };
      },
    },
    lateSessionEnds: {
      label: "the aborted session goes idle without a decide; the host slot frees",
      guard: (s) => s.sessions.some((x) => x.live && x.late),
      step: (s) => ({
        ...s,
        awake: s.up,
        sessions: s.sessions.map((x) => (x.live && x.late ? { ...x, live: false } : x)),
      }),
    },
    outboxPosts: {
      label: "outbox: post each move as a waiter Chat entry with a fixed id (existing id skipped; never a letter)",
      guard: (s) =>
        s.up && s.outboxDue && !s.archived && unposted(s) !== null && unposted(s).pings.some((i) => s.replies[i] === 0),
      step: (s) => {
        const sess = unposted(s);
        const replies = [...s.replies];
        for (const i of sess.pings) if (replies[i] === 0) replies[i] = 1;
        return { ...s, replies };
      },
    },
    outboxMarks: {
      label: "outbox: mark the session posted; project replied for its pings",
      guard: (s) =>
        s.up && s.outboxDue && !s.archived && unposted(s) !== null && unposted(s).pings.every((i) => s.replies[i] === 1),
      step: (s) => {
        const sess = unposted(s);
        const label = [...s.label];
        for (const i of sess.pings) label[i] = "replied";
        return { ...updateSession(s, sess.id, { posted: true }), label };
      },
    },
    outboxBusy: {
      label: "outbox write hits SQLITE_BUSY: arm one retry timer (1, 2, 4, 8 s, then every 30 s)",
      guard: (s) => s.up && s.outboxDue && !s.archived && unposted(s) !== null,
      step: (s) => ({ ...s, outboxDue: false, timerArmed: true }),
    },
    outboxTimerFires: {
      label: "outbox retry timer fires",
      guard: (s) => s.up && s.timerArmed,
      step: (s) => ({ ...s, timerArmed: false, outboxDue: true }),
    },
    outboxSuppresses: {
      label: "card archived before posting: the committed judgment ends suppressed (kept, never posted)",
      guard: (s) => s.up && s.archived && unposted(s) !== null,
      step: (s) => updateSession(s, unposted(s).id, { posted: true, suppressed: true }),
    },
    ownerArchivesCard: {
      label: "the Host owner archives the card: a running session is aborted and failed; nothing new is judged",
      guard: (s) => s.up && !s.archived,
      step: (s) => {
        const sess = running(s);
        const base = { ...s, archived: true };
        return sess === null ? base : failSession(base, sess, true);
      },
    },
    memberRetries0: retry(0),
    memberRetries1: retry(1),
    boardCrashes: {
      label: "board process dies: live sessions, wake and timers are lost; kitchen.db and board.db rows stay",
      guard: (s) => s.up && s.crashes < MAX_CRASHES,
      step: (s) => ({
        ...s,
        up: false,
        awake: false,
        outboxDue: false,
        timerArmed: false,
        crashes: s.crashes + 1,
        sessions: s.sessions.map((x) => ({ ...x, live: false, late: false })),
      }),
    },
    boardStarts: {
      label: "board start: release all holds, running rows failed and their judging pings re-eligible, rebuild labels, replay outbox, wake",
      guard: (s) => !s.up,
      step: (s) => {
        const answer = [...s.answer];
        const label = [...s.label];
        for (const i of PINGS) {
          if (answer[i] === "judging") {
            answer[i] = "none";
            label[i] = "none";
          }
        }
        return {
          ...s,
          up: true,
          awake: true,
          outboxDue: true,
          hold: -1,
          answer,
          label,
          sessions: s.sessions.map((x) => (x.status === "running" ? { ...x, status: "failed" } : x)),
        };
      },
    },
  },

  invariants: {
    "INV-010": {
      rule: "A Waiter ping is judged at most once, and a judged ping stays judged",
      harm: "The waiter answers the same ping twice",
      check: (s) => PINGS.every((i) => s.judgedTimes[i] <= 1 && (!s.judgedEver[i] || s.answer[i] === "judged")),
    },
    "INV-011": {
      rule: "At most one judge session runs per card, and while an aborted session is still running upstream no other session starts on the host",
      harm: "Two answers race and contradict, or two bridge sessions overlap in one process",
      check: (s) => s.sessions.filter((x) => x.live).length <= 1,
    },
    "INV-012": {
      rule: "Each judgment move posts at most one Chat entry, across crashes, retries and re-posts",
      harm: "Duplicate waiter replies",
      check: (s) => s.replies.every((n) => n <= 1),
    },
    "INV-013": {
      rule: "A waiter-authored Chat entry never has a mailbox letter",
      harm: "The waiter pings itself in a loop",
      check: (s) => s.waiterLetters === 0,
    },
    "INV-014": {
      rule: "A ping labelled replied has a judged ping_answer and its reply entry in board.db",
      harm: "The label says answered but no answer shows",
      check: (s) => PINGS.every((i) => s.label[i] !== "replied" || (s.answer[i] === "judged" && s.replies[i] === 1)),
    },
    "INV-015": {
      rule: "A decide after the deadline or after the hold moved changes nothing",
      harm: "A late answer lands after not answered, or beside a newer judge's answer",
      check: (s) =>
        s.sessions.every((x) => !x.committedExpired) &&
        PINGS.every((i) => s.judgedBy[i] === -1 || s.sessions.find((x) => x.id === s.judgedBy[i])?.status === "applied"),
    },
  },

  progress: {
    "PRG-003": {
      rule: "While the board runs, every ping in kitchen.db on a live card can still end replied or not answered",
      harm: "A ping thinks forever",
      pending: (s) => !s.archived && PINGS.some((i) => s.arrived[i] && !final(s.label[i])),
      done: (s) => !s.archived && PINGS.every((i) => !s.arrived[i] || final(s.label[i])),
    },
  },

  terminal: (s) =>
    s.up &&
    !s.awake &&
    !s.timerArmed &&
    s.sessions.every((x) => !x.live && (x.status !== "applied" || x.posted)) &&
    (s.archived || PINGS.every((i) => s.arrived[i] && final(s.label[i]))),

  stateLabel: (s) =>
    `up=${s.up ? "y" : "n"}${s.archived ? " archived" : ""} hold=${s.hold} answer=${s.answer.join(",")} label=${s.label.join(",")} replies=${s.replies.join(",")} sessions=${s.sessions
      .map((x) => `${x.id}:${x.status}${x.live ? "*" : ""}${x.expired ? "x" : ""}${x.posted ? (x.suppressed ? "s" : "p") : ""}`)
      .join(" ")}`,
};

function arrive(i) {
  return {
    label: `ping ${i} reaches kitchen.db (deliverer marks delivered, notify() wakes the router)`,
    guard: (s) => s.up && !s.arrived[i],
    step: (s) => {
      const arrived = [...s.arrived];
      arrived[i] = true;
      return { ...s, arrived, awake: true };
    },
  };
}

function retry(i) {
  return {
    label: `a member clicks Retry on not-answered ping ${i}: delete ping_answer, clear the label, wake`,
    guard: (s) => s.up && !s.archived && s.answer[i] === "not_answered" && s.retries < MAX_RETRIES,
    step: (s) => {
      const answer = [...s.answer];
      const label = [...s.label];
      answer[i] = "none";
      label[i] = "none";
      return { ...s, answer, label, awake: true, retries: s.retries + 1 };
    },
  };
}

function eligible(s) {
  return PINGS.filter((i) => s.arrived[i] && s.answer[i] === "none");
}

function anyLive(s) {
  return s.sessions.some((x) => x.live);
}

function running(s) {
  return s.sessions.find((x) => x.live && !x.late && x.status === "running") ?? null;
}

function unposted(s) {
  return s.sessions.find((x) => x.status === "applied" && !x.posted) ?? null;
}

function updateSession(s, id, patch) {
  return { ...s, sessions: s.sessions.map((x) => (x.id === id ? { ...x, ...patch } : x)) };
}

// fenced = the D33 check inside the kitchen.db transaction: hold token, running row, deadline
export function applyJudgment(s, sess, fenced) {
  const row = s.sessions.find((x) => x.id === sess.id);
  if (fenced && (s.hold !== sess.id || row.status !== "running" || row.expired)) return s;
  const answer = [...s.answer];
  const judgedEver = [...s.judgedEver];
  const judgedBy = [...s.judgedBy];
  const judgedTimes = [...s.judgedTimes];
  for (const i of sess.pings) {
    answer[i] = "judged";
    judgedEver[i] = true;
    judgedBy[i] = sess.id;
    judgedTimes[i] += 1;
  }
  const next = {
    ...s,
    awake: true,
    outboxDue: true,
    hold: s.hold === sess.id ? -1 : s.hold,
    answer,
    judgedEver,
    judgedBy,
    judgedTimes,
  };
  return updateSession(next, sess.id, { status: "applied", live: false, committedExpired: row.expired });
}

// late = abort without waiting: the session stays live (holding the host slot) until it is idle
function failSession(s, sess, late) {
  const answer = [...s.answer];
  const label = [...s.label];
  for (const i of sess.pings) {
    if (answer[i] === "judging") {
      answer[i] = "not_answered";
      label[i] = "not_answered";
    }
  }
  return updateSession(
    { ...s, awake: true, hold: s.hold === sess.id ? -1 : s.hold, answer, label },
    sess.id,
    { status: "failed", live: late, late },
  );
}
