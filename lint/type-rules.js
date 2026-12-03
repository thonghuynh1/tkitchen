import { noOverloads, noPickIntersections } from "./rules/type-declarations.js";
import brandedIds from "./rules/branded-ids.js";
import noBooleanFlags from "./rules/no-boolean-flags.js";

export const typeRules = {
  "branded-ids": brandedIds,
  "no-boolean-flags": noBooleanFlags,
  "no-overloads": noOverloads,
  "no-pick-intersections": noPickIntersections,
};
