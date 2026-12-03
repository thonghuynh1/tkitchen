import rule from "../rules/no-boolean-flags.js";
import { ruleTester } from "./rule-tester.js";

ruleTester.run("no-boolean-flags", rule, {
  invalid: [
    {
      code: "interface State { isLoading: boolean; hasError: boolean; hasData: boolean }",
      errors: [{ messageId: "booleanFlags" }],
    },
    {
      code: "type State = { isOpen?: boolean; isDisabled: boolean };",
      errors: [{ messageId: "booleanFlags" }],
    },
    {
      code: `type State = { "isOpen": boolean; "hasData": boolean };`,
      errors: [{ messageId: "booleanFlags" }],
    },
  ],
  valid: [
    { code: "interface State { isLoading: boolean }" },
    { code: "type Options = { recursive: boolean; force: boolean };" },
    { code: "type State = { isLoading: boolean; hasError: string; isOpen: true };" },
    { code: "type State = { isReady: boolean; hash: boolean; island: boolean };" },
  ],
});
