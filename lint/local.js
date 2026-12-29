import allowedDirectives from "./rules/allowed-directives.js";
import contextTerms from "./rules/context-terms.js";
import maxFileTokens from "./rules/max-file-tokens.js";
import { safetyRules } from "./safety-rules.js";
import { sortImports } from "./rules/sort-imports.js";
import { typeRules } from "./type-rules.js";

const plugin = {
  meta: { name: "local" },
  rules: {
    ...typeRules,
    ...safetyRules,
    "allowed-directives": allowedDirectives,
    "context-terms": contextTerms,
    "max-file-tokens": maxFileTokens,
    "sort-imports": sortImports,
  },
};

export default plugin;
