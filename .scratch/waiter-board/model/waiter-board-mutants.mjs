// Each part's mutants, applied to its own part of the sequenced model.
import slice1Mutants from "./mutants.mjs";
import mailboxMutants from "./mailbox-mutants.mjs";
import judgeMutants from "./judge-mutants.mjs";
import planMutants, { runMutants as planRunMutants } from "./plans-mutants.mjs";
import plansMoveMutants from "./plans-move-mutants.mjs";
import { parts, sequence } from "./waiter-board.mjs";

const into = (key, mutants) =>
  mutants.map((mu) => ({ ...mu, mutate: () => sequence({ ...parts, [key]: mu.mutate(parts[key]) }) }));

export default [
  ...into("board", slice1Mutants),
  ...into("mailbox", mailboxMutants),
  ...into("judge", judgeMutants),
  ...into("plans", planMutants),
  ...into("planRun", planRunMutants),
  ...into("plansMove", plansMoveMutants),
];
