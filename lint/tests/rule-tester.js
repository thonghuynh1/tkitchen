import { describe, it } from "vitest";
import { RuleTester } from "oxlint/plugins-dev";

Object.assign(RuleTester, { describe, it });

export const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });
