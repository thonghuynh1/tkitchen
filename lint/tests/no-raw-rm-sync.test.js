import rule from "../rules/no-raw-rm-sync.js";
import { ruleTester } from "./rule-tester.js";

ruleTester.run("no-raw-rm-sync", rule, {
  invalid: [
    {
      code: "rmSync(dir, { force: true, recursive: true });",
      errors: [{ messageId: "missingRetryBudget" }],
    },
    {
      code: "fs.rmSync(dir, { recursive: true, maxRetries: 20 });",
      errors: [{ messageId: "missingRetryBudget" }],
    },
    {
      code: "rmSync(dir, { force: true, maxRetries: 5, recursive: true, retryDelay: 20 });",
      errors: [{ messageId: "lowRetryBudget" }],
    },
    {
      code: "rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 50 });",
      errors: [{ messageId: "lowRetryBudget" }],
    },
  ],
  valid: [
    { code: "rmSync(file, { force: true });" },
    { code: "rmSync(dir, { force: true, maxRetries: 20, recursive: true, retryDelay: 100 });" },
    { code: "fs.rmSync(dir, { force: true, maxRetries: RETRIES, recursive: true, retryDelay: DELAY });" },
    { code: "rmSync(dir, { recursive: false });" },
  ],
});
