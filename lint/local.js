import allowedDirectives from "./rules/allowed-directives.js";
import contextTerms from "./rules/context-terms.js";
import maxFileTokens from "./rules/max-file-tokens.js";
import noBuiltinModuleLoophole from "./rules/no-builtin-module-loophole.js";
import noComments from "./rules/no-comments.js";
import noPassThrough from "./rules/no-pass-through.js";
import noUnboundedFor from "./rules/no-unbounded-for.js";
import noUnsafeAs from "./rules/no-unsafe-as.js";
import { sortImports } from "./rules/sort-imports.js";
import { typeRules } from "./type-rules.js";

const plugin = {
  meta: { name: "local" },
  rules: {
    ...typeRules,
    "allowed-directives": allowedDirectives,
    "context-terms": contextTerms,
    "max-file-tokens": maxFileTokens,
    "no-builtin-module-loophole": noBuiltinModuleLoophole,
    "no-comments": noComments,
    "no-pass-through": noPassThrough,
    "no-unbounded-for": noUnboundedFor,
    "no-unsafe-as": noUnsafeAs,
    "sort-imports": sortImports,
  },
};

export default plugin;
