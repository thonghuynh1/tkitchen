import rule from "../rules/max-file-tokens.js";
import { ruleTester } from "./rule-tester.js";

const WRAPPER = 'export const a = "";'.length;
const BUDGET = 100;
const CHARS_PER_TOKEN = 4;
const AT_BUDGET = BUDGET * CHARS_PER_TOKEN;
const OVER_BUDGET = AT_BUDGET + CHARS_PER_TOKEN;
const options = [{ max: BUDGET }];

function sized(characters) {
  return `export const a = "${"x".repeat(characters - WRAPPER)}";`;
}

ruleTester.run("max-file-tokens", rule, {
  invalid: [{ code: sized(OVER_BUDGET), errors: [{ messageId: "tooLong" }], options }],
  valid: [{ code: sized(AT_BUDGET), options }],
});
