import path from "node:path";
import { readFileSync } from "node:fs";
import { removeComment } from "../remove-comment.js";

const DIRECTIVE =
  /^\s*(?<kind>oxlint-disable(?:-next-line|-line)?|eslint-disable(?:-next-line|-line)?|@ts-expect-error|oxfmt-ignore|prettier-ignore)\b(?<rest>.*)$/u;
const FIRST = 0;
const cache = new Map();

function reviewed(entry) {
  return typeof entry.reason === "string" && entry.reason.trim() !== "";
}

function allowlist(file) {
  if (!cache.has(file)) {
    const entries = JSON.parse(readFileSync(file, "utf8"));
    cache.set(
      file,
      new Set(entries.filter((entry) => reviewed(entry)).map((entry) => `${entry.file}\0${entry.directive}`)),
    );
  }
  return cache.get(file);
}

function directiveIn(comment) {
  const match = DIRECTIVE.exec(comment.value);
  if (match === null) {
    return "";
  }
  return `${match.groups.kind}${match.groups.rest}`.trim();
}

function create(context) {
  const allowed = allowlist(context.options[FIRST].allowlist);
  const file = path.relative(process.cwd(), context.filename).replaceAll("\\", "/");
  return {
    "Program:exit"() {
      const removal = removeComment(context.sourceCode.text);
      for (const comment of context.sourceCode.getAllComments()) {
        const directive = directiveIn(comment);
        if (directive !== "" && !allowed.has(`${file}\0${directive}`)) {
          context.report({ data: { directive }, fix: removal(comment), loc: comment.loc, messageId: "directive" });
        }
      }
    },
  };
}

const rule = {
  create,
  meta: {
    fixable: "code",
    messages: {
      directive: "'{{directive}}' is not on the reviewed allowlist. Fix the code instead of silencing the check.",
    },
    schema: [
      {
        additionalProperties: false,
        properties: { allowlist: { type: "string" } },
        required: ["allowlist"],
        type: "object",
      },
    ],
    type: "problem",
  },
};

export default rule;
