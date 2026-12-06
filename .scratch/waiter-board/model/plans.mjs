// Ticket 08 — a card holds a plan (plan runner phase 2: plan store and brain).
// One card, one plan's life per run (a plan opened after the first ended is a fresh copy of the same
// space); a second open while the plan is live is refused (the mutant lets it through).
// Two judge sessions (A, B) write revisions from the revision they last read, so a save can be stale.
// The router asks a verifier and a reviewer session; agents hold steps and act with the version they
// last read. kitchen.db rows: plan, plan_revision, plan_step, plan_step_run, plan_question,
// plan_validation, plan_decision. Ghost flags record what the store let through.
//
// Abstractions (kept on purpose; each has a test elsewhere):
// - revision content is one of two step lists: full (s0, s1; s1 depends on s0) or short (s0 only).
// - one question per plan; who may answer (owner, judge for a member) is a unit test (D58, D61).
// - RELEASE_LIMIT, VERDICT_LIMIT and ESCALATE_AFTER stand for Mimer's three (D57, D59).
// - "the router only acts on the to-do list" is modelled by router guards; the store itself is wider
//   (owner force, a submit without validation), which the unit tables cover (D53).
// - two parts, run in turn (D64): "draft" opens and plans until the hand-over (stale saves, questions,
//   verify, escalation, approval); "run" starts from a handed-over plan and carries its steps, with one
//   writer (A, always fresh; staleness is the draft part's) saving a newer revision beside the running
//   steps (Q12), one implementer (A) and B as reviewer (router.review.*.A exists only in the fresh-eyes
//   mutant, which lets A review its own step; otherwise its guard could never pass).
// - each part checks the properties it can break: INV-016 and INV-019 belong to the draft part (the run
//   part has one always-fresh writer and no open), INV-018 and INV-021 to the run part (the draft part has
//   no step moves); waiter-board.mjs runs both parts, so the whole map still checks every id.
// - crashes are not here: one store transaction is one action; the DST sim crashes between them.
// - PRG-004 is "can still finish" (reachability), as PRG-003.
const SESS = ["A", "B"];
const CONTENT = { full: ["s0", "s1"], short: ["s0"] };
const DEPENDS = { s0: [], s1: ["s0"] };
const MAX_REV = 2;
const RELEASE_LIMIT = 2;
const VERDICT_LIMIT = 2;
const ESCALATE_AFTER = 2;
const ENDED = ["closed", "skipped"];
const LIVE = ["draft", "pending_approval", "approved"];

const json = (v) => JSON.stringify(v);
const emptyRun = () => ({ status: "pending", session: null, verdicts: 0, releases: 0 });

function newPlan() {
  return {
    status: "draft",
    rev: 0,
    contents: [null],
    writers: [null],
    rejected: [false],
    validation: [null], // per revision: { verdict, by } | null
    forced: false,
    approvedRev: null,
    handedOverRev: null,
    question: "none", // none | open | answered
    incorporated: true,
    notReadyStreak: 0,
    escalated: false,
    runs: {}, // plan_step_run by step key; never removed
  };
}

const curIndex = (s) => {
  const i = s.plans.length - 1;
  return i >= 0 && !ENDED.includes(s.plans[i].status) ? i : -1;
};
const cur = (s) => (curIndex(s) === -1 ? null : s.plans[curIndex(s)]);
const withPlan = (s, patch) => {
  const i = curIndex(s);
  return { ...s, plans: s.plans.map((p, j) => (j === i ? { ...p, ...patch } : p)) };
};
// Every write bumps the row's version, so no session has read the new one yet (fresh = read the latest).
const withRun = (s, key, patch) => {
  const p = cur(s);
  const next = withPlan(s, { runs: { ...p.runs, [key]: { ...p.runs[key], ...patch } } });
  return { ...next, fresh: { ...s.fresh, [key]: false } };
};
const handedKeys = (p) => (p.handedOverRev === null ? [] : CONTENT[p.contents[p.handedOverRev]]);
const settled = (p, key) => DEPENDS[key].every((d) => !handedKeys(p).includes(d) || ["done", "awaiting_merge"].includes(p.runs[d].status));
const stepLive = (p, key) => p !== null && !ENDED.includes(p.status) && handedKeys(p).includes(key);

// The brain (D60): the plan's to-do list in Mimer's order.
export function nextActions(p) {
  if (p === null || ENDED.includes(p.status)) return [];
  const out = [];
  if (p.question === "open") out.push({ kind: "answer_question", takenBy: "person" });
  if (p.status === "pending_approval") out.push({ kind: "approve", takenBy: "person" });
  if (p.status === "draft" && p.question !== "open") {
    const v = p.validation[p.rev];
    if (p.escalated) out.push({ kind: "decide_escalation", takenBy: "person" });
    else if (p.rev === 0) out.push({ kind: "plan", takenBy: "judge" });
    else if (p.rejected[p.rev] || !p.incorporated) out.push({ kind: "revise", takenBy: "judge" });
    else if (v === null) out.push({ kind: "verify", takenBy: "router" });
    else if (v.verdict === "not_ready" && !p.forced) out.push({ kind: "revise", takenBy: "judge" });
    else out.push({ kind: "submit", takenBy: "router" });
  }
  if (p.status === "approved" && p.handedOverRev !== p.approvedRev) out.push({ kind: "hand_over", takenBy: "person" });
  for (const key of handedKeys(p)) {
    const st = p.runs[key].status;
    if (st === "pending" && settled(p, key)) out.push({ kind: "implement", takenBy: "router", key });
    if (st === "ready_for_review") out.push({ kind: "review", takenBy: "router", key });
    if (st === "changes_requested") out.push({ kind: "rework", takenBy: "judge", key });
    if (st === "awaiting_merge") out.push({ kind: "merge", takenBy: "person", key });
    if (st === "failed") out.push({ kind: "step_failed", takenBy: "person", key });
  }
  if (
    p.status === "approved" &&
    p.handedOverRev === p.approvedRev &&
    handedKeys(p).every((k) => p.runs[k].status === "done")
  )
    out.push({ kind: "close", takenBy: "router" });
  return out;
}

// checkBase = the store's base-revision check (D55); the ghost records a stale save that got through.
export function applySave(s, p, content, checkBase) {
  const plan = cur(s);
  const base = s.seenRev[p];
  if (checkBase && base !== plan.rev) return s;
  if (plan.rev > 0 && plan.contents[plan.rev] === content) return { ...s, seenRev: { ...s.seenRev, [p]: plan.rev } };
  const rev = plan.rev + 1;
  const runs = { ...plan.runs };
  for (const k of CONTENT[content]) if (runs[k] === undefined) runs[k] = emptyRun();
  const next = withPlan(s, {
    status: "draft",
    rev,
    contents: [...plan.contents, content],
    writers: [...plan.writers, p],
    rejected: [...plan.rejected, false],
    validation: [...plan.validation, null],
    forced: false,
    incorporated: plan.question === "answered" ? true : plan.incorporated,
    runs,
  });
  const kept = Object.keys(plan.runs).every((k) => json(cur(next).runs[k]) === json(plan.runs[k]));
  return {
    ...next,
    seenRev: { ...next.seenRev, [p]: rev },
    staleSave: s.staleSave || base !== plan.rev,
    saveTouchedRuns: s.saveTouchedRuns || !kept,
  };
}

// checkVersion = the store's step version check (D57); the ghost records a stale write that got through.
export function stepAct(s, key, sess, patch, checkVersion) {
  const run = cur(s).runs[key];
  const fresh = s.fresh[key];
  if (checkVersion && !fresh) return s;
  const next = withRun(s, key, patch(run));
  return { ...next, staleStep: s.staleStep || !fresh };
}

const peek = (s, key) => ({ ...s, fresh: { ...s.fresh, [key]: true } });

function baseActions(o) {
  const a = {
    open: {
      label: "owner or judge opens a plan on the card; the store refuses while one is open (D52)",
      guard: (s) => s.plans.length === 0 || (o.openIgnoresOpen && s.plans.length === 1 && cur(s) !== null),
      step: (s) => ({ ...s, plans: [...s.plans, newPlan()], seenRev: { A: 0, B: 0 } }),
    },
    "owner.skip": {
      label: "owner skips a draft plan with a reason",
      guard: (s) => cur(s)?.status === "draft",
      step: (s) => withPlan(s, { status: "skipped" }),
    },
    "owner.close": {
      label: "owner closes the plan by hand, any time",
      guard: (s) => cur(s) !== null,
      step: (s) => withPlan(s, { status: "closed" }),
    },
    "judge.ask": {
      label: "judge asks the plan's question (standing move)",
      guard: (s) => cur(s)?.question === "none",
      step: (s) => withPlan(s, { question: "open" }),
    },
    "person.answer": {
      label: "the owner answers, or the judge records a member's answer (D58)",
      guard: (s) => cur(s)?.question === "open",
      step: (s) => withPlan(s, { question: "answered", incorporated: false }),
    },
    "owner.approve": {
      label: "owner approves the current revision",
      guard: (s) => cur(s)?.status === "pending_approval",
      step: (s) => withPlan(s, { status: "approved", approvedRev: cur(s).rev }),
    },
    "owner.reject": {
      label: "owner rejects the current revision",
      guard: (s) => cur(s)?.status === "pending_approval",
      step: (s) => withPlan(s, { status: "draft", rejected: cur(s).rejected.map((r, i) => r || i === cur(s).rev) }),
    },
    "owner.handOver": {
      label: "owner hands the approved revision to the router",
      guard: (s) => cur(s)?.status === "approved" && cur(s).handedOverRev !== cur(s).approvedRev,
      step: (s) => withPlan(s, { handedOverRev: cur(s).approvedRev }),
    },
    "owner.decide.revise": {
      label: "owner decides an escalation: revise again",
      guard: (s) => cur(s)?.status === "draft" && cur(s).escalated,
      step: (s) => withPlan(s, { escalated: false, notReadyStreak: 0, rejected: cur(s).rejected.map((r, i) => r || i === cur(s).rev) }),
    },
    "owner.decide.submit": {
      label: "owner decides an escalation: force the submit (recorded)",
      guard: (s) => cur(s)?.status === "draft" && cur(s).escalated,
      step: (s) => withPlan(s, { escalated: false, notReadyStreak: 0, forced: true }),
    },
    "router.submit": {
      label: "router submits the validated current revision",
      guard: (s) => {
        const p = cur(s);
        if (p?.status !== "draft" || p.question === "open" || p.escalated || p.rev === 0) return false;
        if (p.rejected[p.rev] || !p.incorporated) return false;
        const v = p.validation[p.rev];
        return o.submitIgnoresNotReady ? v !== null : v !== null && (v.verdict === "ready" || p.forced);
      },
      step: (s) => withPlan(s, { status: "pending_approval" }),
    },
    "router.close": {
      label: "router closes the plan once every handed-over step is done",
      guard: (s) => {
        const p = cur(s);
        return p?.status === "approved" && p.handedOverRev === p.approvedRev && handedKeys(p).every((k) => p.runs[k].status === "done");
      },
      step: (s) => withPlan(s, { status: "closed" }),
    },
  };
  for (const p of SESS) {
    a["judge.read." + p] = {
      label: "judge session " + p + " reads the plan",
      guard: (s) => cur(s) !== null && s.seenRev[p] !== cur(s).rev,
      step: (s) => ({ ...s, seenRev: { ...s.seenRev, [p]: cur(s).rev } }),
    };
    for (const c of Object.keys(CONTENT)) {
      a["judge.save." + p + "." + c] = {
        label: "judge session " + p + " saves a " + c + " revision from the revision it read",
        guard: (s) => LIVE.includes(cur(s)?.status) && cur(s).rev < MAX_REV,
        step: (s) => (o.saveTouchesRuns ? resetRuns(applySave(s, p, c, !o.saveIgnoresBase)) : applySave(s, p, c, !o.saveIgnoresBase)),
      };
    }
    for (const verdict of ["ready", "not_ready"]) {
      a["router.verify." + p + "." + verdict] = {
        label: "router asks verifier session " + p + "; it records " + verdict,
        guard: (s) => {
          const q = cur(s);
          if (q?.status !== "draft" || q.question === "open" || q.escalated || q.rev === 0) return false;
          if (q.rejected[q.rev] || !q.incorporated || q.validation[q.rev] !== null) return false;
          return o.verifyOwnRevision || q.writers[q.rev] !== p;
        },
        step: (s) => {
          const q = cur(s);
          const streak = verdict === "ready" ? 0 : q.notReadyStreak + 1;
          const next = withPlan(s, {
            validation: q.validation.map((v, i) => (i === q.rev ? { verdict, by: p } : v)),
            notReadyStreak: streak,
            escalated: streak >= ESCALATE_AFTER,
          });
          return { ...next, selfVerify: s.selfVerify || q.writers[q.rev] === p };
        },
      };
    }
  }
  for (const key of Object.keys(DEPENDS)) {
    const run = (s) => cur(s).runs[key];
    for (const sess of SESS) {
      a["router.implement." + key + "." + sess] = {
        label: "router starts " + key + " with agent session " + sess,
        guard: (s) => stepLive(cur(s), key) && run(s).status === "pending" && (o.implementIgnoresDeps || settled(cur(s), key)),
        step: (s) => withRun(s, key, { status: "in_progress", session: sess }),
      };
      a["router.review." + key + "." + sess] = {
        label: "router asks reviewer session " + sess + " for " + key,
        guard: (s) =>
          stepLive(cur(s), key) && run(s).status === "ready_for_review" && (o.reviewOwnStep || run(s).session !== sess),
        step: (s) => ({ ...withRun(s, key, { status: "in_review" }), selfReview: s.selfReview || run(s).session === sess }),
      };
      const holder = (st) => (s) => stepLive(cur(s), key) && run(s).status === st && run(s).session === sess;
      const act = (name, st, patch) => {
        a["agent." + name + "." + key + "." + sess] = {
          label: "agent session " + sess + " " + name + " on " + key + " with the version it read",
          guard: holder(st),
          step: (s) => stepAct(s, key, sess, patch, !o.stepIgnoresVersion),
        };
      };
      act("submitForReview", "in_progress", () => ({ status: "ready_for_review" }));
      act("fail", "in_progress", () => ({ status: "failed" }));
      act("release", "in_progress", (r) => ({
        status: r.releases + 1 >= RELEASE_LIMIT ? "failed" : "pending",
        releases: r.releases + 1,
        session: r.releases + 1 >= RELEASE_LIMIT ? r.session : null,
      }));
    }
    const inReview = (s) => stepLive(cur(s), key) && run(s).status === "in_review";
    a["reviewer.requestChanges." + key] = {
      label: "the reviewer requests changes on " + key + " (the last verdict goes to awaiting merge)",
      guard: inReview,
      step: (s) => {
        const v = run(s).verdicts + 1;
        return withRun(s, key, { status: v >= VERDICT_LIMIT ? "awaiting_merge" : "changes_requested", verdicts: v });
      },
    };
    a["reviewer.approve." + key] = {
      label: "the reviewer approves or comments on " + key,
      guard: inReview,
      step: (s) => withRun(s, key, { status: "awaiting_merge", verdicts: run(s).verdicts + 1 }),
    };
    a["agent.peek." + key] = {
      label: "the holder of " + key + " reads its version",
      guard: (s) => stepLive(cur(s), key) && run(s).session !== null && !s.fresh[key],
      step: (s) => peek(s, key),
    };
    a["router.feedback." + key] = {
      label: "a person's PR feedback sends " + key + " back; the verdict round resets",
      guard: (s) => stepLive(cur(s), key) && run(s).status === "awaiting_merge",
      step: (s) => withRun(s, key, { status: "changes_requested", verdicts: 0 }),
    };
    a["judge.rework." + key] = {
      label: "judge sends " + key + " back to its implementer",
      guard: (s) => !o.reworkNever && stepLive(cur(s), key) && run(s).status === "changes_requested",
      step: (s) => withRun(s, key, { status: "in_progress" }),
    };
    a["router.merged." + key] = {
      label: "the PR of " + key + " merged",
      guard: (s) => stepLive(cur(s), key) && run(s).status === "awaiting_merge",
      step: (s) => (o.mergedKeepsAwaiting ? withRun(s, key, {}) : withRun(s, key, { status: "done" })),
    };
    a["owner.retry." + key] = {
      label: "owner retries failed " + key + " (agent releases reset)",
      guard: (s) => stepLive(cur(s), key) && run(s).status === "failed",
      step: (s) => withRun(s, key, { status: "in_progress", releases: 0 }),
    };
  }
  return a;
}

function resetRuns(s) {
  const p = cur(s);
  if (p === null) return s;
  const runs = Object.fromEntries(Object.keys(p.runs).map((k) => [k, emptyRun()]));
  const kept = Object.keys(p.runs).every((k) => json(runs[k]) === json(p.runs[k]));
  return { ...withPlan(s, { runs }), saveTouchedRuns: s.saveTouchedRuns || !kept };
}

// The to-do kinds and the model actions that carry them out (INV-017).
const CARRIES = {
  answer_question: () => "person.answer",
  approve: () => "owner.approve",
  decide_escalation: () => "owner.decide.",
  plan: () => "judge.save.",
  revise: () => "judge.save.",
  verify: () => "router.verify.",
  submit: () => "router.submit",
  hand_over: () => "owner.handOver",
  implement: (k) => "router.implement." + k + ".",
  review: (k) => "router.review." + k + ".",
  rework: (k) => "judge.rework." + k,
  merge: (k) => "router.merged." + k,
  step_failed: (k) => "owner.retry." + k,
  close: () => "router.close",
};
const ROUTER_KIND = [
  ["router.verify.", () => "verify"],
  ["router.submit", () => "submit"],
  ["router.implement.", (n) => "implement:" + n.split(".")[2]],
  ["router.review.", (n) => "review:" + n.split(".")[2]],
  ["router.merged.", (n) => "merge:" + n.split(".")[2]],
  ["router.close", () => "close"],
];

const STEP_ACTION = /^(router\.(implement|review|feedback|merged|close)|agent\.|reviewer\.|judge\.rework|owner\.retry)/;
const RUN_DROPS = /^(open|person\.answer|owner\.(skip|reject|decide\.)|judge\.(ask|read\.|save\.B\.)|router\.verify\.(A\.|B\.not_ready)|router\.implement\.s[01]\.B|agent\.[a-zA-Z]+\.s[01]\.B)/;

function handedOverPlan() {
  const p = newPlan();
  return {
    ...p,
    status: "approved",
    rev: 1,
    contents: [null, "full"],
    writers: [null, "A"],
    rejected: [false, false],
    validation: [null, { verdict: "ready", by: "B" }],
    approvedRev: 1,
    handedOverRev: 1,
    runs: { s0: emptyRun(), s1: emptyRun() },
  };
}

const SELF_REVIEW = /^router\.review\.s[01]\.A$/;
const DRAFT_ONLY = ["INV-016", "INV-019"];
const RUN_ONLY = ["INV-018", "INV-021"];

function forMode(all, mode, o) {
  if (mode === "run")
    return Object.fromEntries(Object.entries(all).filter(([n]) => !RUN_DROPS.test(n) && (o.reviewOwnStep || !SELF_REVIEW.test(n))));
  return Object.fromEntries(
    Object.entries(all)
      .filter(([n]) => !STEP_ACTION.test(n))
      .map(([n, x]) => [n, { ...x, guard: (s) => (cur(s)?.handedOverRev ?? null) === null && x.guard(s) }]),
  );
}

export function makePlans(o = {}, mode = "draft") {
  const actions = forMode(o.patchActions ? o.patchActions(baseActions(o)) : baseActions(o), mode, o);
  const brain = o.nextActions ?? nextActions;
  const enabled = (s, prefix) => Object.entries(actions).some(([n, x]) => n.startsWith(prefix) && x.guard(s));
  const anyPlans = (s, f) => s.plans.every(f);
  return {
    name: "waiter-board-ticket-08-plans-" + mode,
    description:
      "Bounded model of the plan store and brain on one card: open / skip / close, two judge sessions saving whole revisions from what they read, verify, submit, approve, reject, hand over, escalation, one question, two steps (s1 depends on s0) through implement, review, verdicts, merge, release, fail, retry, with versions",
    bounds: { maxStates: 400000, maxDepth: 60, maxGraphStates: 200 },

    init: () => ({
      plans: mode === "run" ? [handedOverPlan()] : [],
      seenRev: mode === "run" ? { A: 1, B: 1 } : { A: 0, B: 0 },
      fresh: { s0: false, s1: false }, // the step's holder has read its latest version
      selfVerify: false,
      selfReview: false,
      staleSave: false,
      saveTouchedRuns: false,
      staleStep: false,
    }),

    actions,

    invariants: Object.fromEntries(Object.entries({
      "INV-016": {
        rule: "A save on a stale base revision changes nothing",
        harm: "A planner's revision silently overwrites one it never saw",
        check: (s) => !s.staleSave,
      },
      "INV-017": {
        rule: "Every action the brain lists can be carried out by its taker, and the router acts only on listed actions",
        harm: "The router, the judge and the board disagree on what may happen",
        check: (s) => {
          const p = cur(s);
          if (mode === "draft" && p !== null && p.handedOverRev !== null) return true; // the run part's
          const listed = brain(p);
          const bound = p !== null && p.rev >= MAX_REV;
          const carried = listed.every((x) => (bound && (x.kind === "plan" || x.kind === "revise")) || enabled(s, CARRIES[x.kind](x.key)));
          const names = new Set(listed.map((x) => (x.key ? x.kind + ":" + x.key : x.kind)));
          const routerListed = Object.entries(actions).every(([n, x]) => {
            const hit = ROUTER_KIND.find(([pre]) => n.startsWith(pre));
            return !hit || !x.guard(s) || names.has(hit[1](n));
          });
          return carried && routerListed;
        },
      },
      "INV-018": {
        rule: "No save changes or deletes a plan_step_run row",
        harm: "Finished steps reset after a revision",
        check: (s) => !s.saveTouchedRuns,
      },
      "INV-019": {
        rule: "A card never has two plans that are neither closed nor skipped",
        harm: "The judge and the router act on different plans of one card",
        check: (s) => s.plans.filter((p) => !ENDED.includes(p.status)).length <= 1,
      },
      "INV-020": {
        rule: "No session verifies a revision it wrote or reviews a step it implemented",
        harm: "Fresh eyes are lost",
        check: (s) => !s.selfVerify && !s.selfReview,
      },
      "INV-021": {
        rule: "A step update with a stale version changes nothing",
        harm: "Two agents both think they hold the step",
        check: (s) => !s.staleStep,
      },
      "INV-022": {
        rule: "A plan in approved has approved_rev = current_rev",
        harm: "Work starts from a revision nobody approved",
        check: (s) => anyPlans(s, (p) => p.status !== "approved" || p.approvedRev === p.rev),
      },
    }).filter(([id]) => !(mode === "run" ? DRAFT_ONLY : RUN_ONLY).includes(id))),

    progress: mode === "draft" ? {} : {
      "PRG-004": {
        rule: "While a plan is approved and handed over, every handed-over step can still reach done",
        harm: "A step of an approved plan gets stuck with no move left",
        pending: (s) => {
          const p = cur(s);
          return mode === "run" && p !== null && p.status === "approved" && p.handedOverRev !== null && handedKeys(p).some((k) => p.runs[k].status !== "done");
        },
        done: (s) => {
          const p = cur(s);
          return p !== null && p.handedOverRev !== null && handedKeys(p).every((k) => p.runs[k].status === "done");
        },
      },
    },

    terminal: (s) =>
      s.plans.length > 0 && (cur(s) === null || (mode === "draft" && cur(s).handedOverRev !== null)),

    stateLabel: (s) => {
      const p = cur(s);
      if (p === null) return "plans=" + s.plans.map((x) => x.status).join(",");
      return (
        "plan" + s.plans.length + " " + p.status + " r" + p.rev + " q=" + p.question +
        " steps=" + Object.entries(p.runs).map(([k, r]) => k + ":" + r.status).join(",")
      );
    },
  };
}

export const planning = makePlans({}, "draft");
export const running = makePlans({}, "run");
export default planning;
