// Each part's mutants, applied to its own half of the composed model.
import slice1 from "./model.mjs";
import mailbox from "./mailbox.mjs";
import slice1Mutants from "./mutants.mjs";
import mailboxMutants from "./mailbox-mutants.mjs";
import { compose } from "./waiter-board.mjs";

export default [
  ...slice1Mutants.map((mu) => ({ ...mu, mutate: () => compose(mu.mutate(slice1), mailbox) })),
  ...mailboxMutants.map((mu) => ({ ...mu, mutate: () => compose(slice1, mu.mutate(mailbox)) })),
];
