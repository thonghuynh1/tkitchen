import rule from "../rules/no-unbounded-for.js";
import { ruleTester } from "./rule-tester.js";

ruleTester.run("no-unbounded-for", rule, {
  invalid: [
    { code: "for (;;) {}", errors: [{ messageId: "unboundedFor" }] },
    { code: "for (let i = 0;; i++) {}", errors: [{ messageId: "unboundedFor" }] },
  ],
  valid: [
    { code: "for (let i = 0; i < 10; i++) {}" },
    { code: "for (; hasTime(); ) {}" },
    { code: "for (const item of items) {}" },
    { code: "while (true) {}" },
  ],
});
