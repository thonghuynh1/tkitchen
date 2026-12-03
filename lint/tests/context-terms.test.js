import { ruleTester } from "./rule-tester.js";
import rule from "../rules/context-terms.js";

ruleTester.run("context-terms", rule, {
  invalid: [
    { code: "const handlers = [];", errors: [{ messageId: "avoided" }] },
    { code: "interface Menu { readonly trackedBranch: string; }", errors: [{ messageId: "avoided" }] },
  ],
  valid: [{ code: "const station = 1;" }, { code: "const eventually = true;" }],
});
