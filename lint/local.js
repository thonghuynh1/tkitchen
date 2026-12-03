import { noOverloads, noPickIntersections } from "./rules/type-declarations.js";
import allowedDirectives from "./rules/allowed-directives.js";
import brandedIds from "./rules/branded-ids.js";
import contextTerms from "./rules/context-terms.js";
import maxFileTokens from "./rules/max-file-tokens.js";
import noBooleanFlags from "./rules/no-boolean-flags.js";
import noComments from "./rules/no-comments.js";
import noPassThrough from "./rules/no-pass-through.js";
import noUnsafeAs from "./rules/no-unsafe-as.js";
import { sortImports } from "./rules/sort-imports.js";

const plugin = {
  meta: { name: "local" },
  rules: {
    "allowed-directives": allowedDirectives,
    "branded-ids": brandedIds,
    "context-terms": contextTerms,
    "max-file-tokens": maxFileTokens,
    "no-boolean-flags": noBooleanFlags,
    "no-comments": noComments,
    "no-overloads": noOverloads,
    "no-pass-through": noPassThrough,
    "no-pick-intersections": noPickIntersections,
    "no-unsafe-as": noUnsafeAs,
    "sort-imports": sortImports,
  },
};

export default plugin;
