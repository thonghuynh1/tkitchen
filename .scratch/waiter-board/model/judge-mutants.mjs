// Ticket 03 mutants: each removes one guard the plan relies on and must break its rule.
import { applyJudgment } from "./judge.mjs";

const on = (m, name, patch) => ({ ...m, actions: { ...m.actions, [name]: { ...m.actions[name], ...patch } } });
const runningOf = (s) => s.sessions.find((x) => x.live && !x.late && x.status === "running") ?? null;

export default [
  {
    label: "router starts a session without taking the per-card hold or the host slot",
    expect: "INV-011",
    mutate: (m) =>
      on(m, "routerStartsSession", {
        guard: (s) =>
          s.up && s.awake && !s.archived && [0, 1].some((i) => s.arrived[i] && s.answer[i] === "none") && s.starts < 2,
      }),
  },
  {
    label: "router frees the host slot when it aborts, before the aborted session is idle",
    expect: "INV-011",
    mutate: (m) =>
      on(m, "routerStartsSession", {
        guard: (s) =>
          s.up &&
          s.awake &&
          !s.archived &&
          s.hold === -1 &&
          !s.sessions.some((x) => x.live && !x.late) &&
          [0, 1].some((i) => s.arrived[i] && s.answer[i] === "none") &&
          s.starts < 2,
      }),
  },
  {
    label: "start-up rebuild treats judged-but-unposted pings as new",
    expect: "INV-010",
    mutate: (m) =>
      on(m, "boardStarts", {
        step: (s) => {
          const base = m.actions.boardStarts.step(s);
          const answer = base.answer.map((a, i) => (a === "judged" && s.label[i] !== "replied" ? "none" : a));
          return { ...base, answer };
        },
      }),
  },
  {
    label: "outbox posts replies with fresh ids (no skip for an existing entry)",
    expect: "INV-012",
    mutate: (m) =>
      on(m, "outboxPosts", {
        guard: (s) => s.up && s.outboxDue && !s.archived && s.sessions.some((x) => x.status === "applied" && !x.posted),
        step: (s) => {
          const sess = s.sessions.find((x) => x.status === "applied" && !x.posted);
          const replies = [...s.replies];
          for (const i of sess.pings) replies[i] += 1;
          return { ...s, replies };
        },
      }),
  },
  {
    label: "waiter reply goes through parseMentionsWaiter and writes a letter",
    expect: "INV-013",
    mutate: (m) =>
      on(m, "outboxPosts", {
        step: (s) => ({ ...m.actions.outboxPosts.step(s), waiterLetters: s.waiterLetters + 1 }),
      }),
  },
  {
    label: "replied is projected when decide commits, before the outbox posts",
    expect: "INV-014",
    mutate: (m) =>
      on(m, "judgeDecides", {
        step: (s) => {
          const next = m.actions.judgeDecides.step(s);
          const label = next.label.map((l, i) => (next.answer[i] === "judged" ? "replied" : l));
          return { ...next, label };
        },
      }),
  },
  {
    label: "applyJudgment checks hold and row but not deadline_at (decide after the deadline, before the timer)",
    expect: "INV-015",
    mutate: (m) =>
      on(m, "judgeDecides", {
        step: (s) => {
          const sess = runningOf(s);
          const row = { ...sess, expired: false };
          const masked = { ...s, sessions: s.sessions.map((x) => (x.id === sess.id ? row : x)) };
          const after = applyJudgment(masked, row, true);
          return {
            ...after,
            sessions: after.sessions.map((x) => (x.id === sess.id ? { ...x, expired: sess.expired, committedExpired: sess.expired } : x)),
          };
        },
      }),
  },
  {
    label: "a late decide from an aborted session is applied without the fence",
    expect: "INV-015",
    mutate: (m) =>
      on(m, "lateDecide", {
        step: (s) => {
          const sess = s.sessions.find((x) => x.live && x.late);
          const after = applyJudgment(s, sess, false);
          return { ...after, sessions: after.sessions.map((x) => (x.id === sess.id ? { ...x, live: false } : x)) };
        },
      }),
  },
  {
    label: "board start keeps judging rows from the crashed session",
    expect: "PRG-003",
    mutate: (m) =>
      on(m, "boardStarts", {
        step: (s) => ({
          ...s,
          up: true,
          awake: true,
          outboxDue: true,
          hold: -1,
          sessions: s.sessions.map((x) => (x.status === "running" ? { ...x, status: "failed" } : x)),
        }),
      }),
  },
];
