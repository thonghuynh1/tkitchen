// Ticket 08 mutants: each removes one rule the plan relies on and must break its id.
// The default list targets the draft part; runMutants targets the run part.
import { makePlans, nextActions } from "./plans.mjs";

const draft = (label, expect, o) => ({ label, expect, mutate: () => makePlans(o, "draft") });
const run = (label, expect, o) => ({ label, expect, mutate: () => makePlans(o, "run") });

const keepApproved = (actions) =>
  Object.fromEntries(
    Object.entries(actions).map(([n, x]) =>
      n.startsWith("judge.save.")
        ? [
            n,
            {
              ...x,
              step: (s) => {
                const before = s.plans.at(-1);
                const after = x.step(s);
                if (before?.status !== "approved") return after;
                return { ...after, plans: after.plans.map((p, i) => (i === after.plans.length - 1 ? { ...p, status: "approved" } : p)) };
              },
            },
          ]
        : [n, x],
    ),
  );

export default [
  draft("the store opens a second plan while one is open", "INV-019", { openIgnoresOpen: true }),
  draft("a save skips the base-revision check", "INV-016", { saveIgnoresBase: true }),
  draft("the writer of a revision may verify it", "INV-020", { verifyOwnRevision: true }),
  draft("the router submits a revision its verifier found not ready", "INV-017", { submitIgnoresNotReady: true }),
  draft("a save on an approved plan keeps it approved", "INV-022", { patchActions: keepApproved }),
  draft("the brain lists submit before verify", "INV-017", {
    nextActions: (p) => nextActions(p).map((x) => (x.kind === "verify" ? { kind: "submit", takenBy: "router" } : x)),
  }),
];

export const runMutants = [
  run("a save resets the step progress rows", "INV-018", { saveTouchesRuns: true }),
  run("the implementer of a step may review it", "INV-020", { reviewOwnStep: true }),
  run("a step update skips the version check", "INV-021", { stepIgnoresVersion: true }),
  run("the router starts a step before its dependency settles", "INV-017", { implementIgnoresDeps: true }),
  run("the judge cannot rework a step that has changes requested", "INV-017", { reworkNever: true }),
  run("a merged PR leaves its step awaiting merge", "PRG-004", { mergedKeepsAwaiting: true }),
  run("a save beside running steps keeps the plan approved", "INV-022", { patchActions: keepApproved }),
];
