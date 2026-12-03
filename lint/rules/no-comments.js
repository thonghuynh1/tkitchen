import { removeComment } from "../remove-comment.js";

const DIRECTIVE =
  /^\s*(?:oxlint-disable|oxlint-enable|eslint-disable|eslint-enable|@ts-expect-error|oxfmt-ignore|prettier-ignore)/u;
const FIRST = 0;
const START = 0;
const END = 1;
const DOCUMENTABLE = new Set([
  "MethodDefinition",
  "PropertyDefinition",
  "Property",
  "TSMethodSignature",
  "TSPropertySignature",
]);

function isJsDoc(comment) {
  return comment.type === "Block" && comment.value.startsWith("*");
}

function isShebang(comment) {
  return comment.type === "Shebang";
}

function isExported(node) {
  for (let ancestor = node; typeof ancestor === "object" && ancestor !== null; ancestor = ancestor.parent) {
    if (ancestor.type === "ExportNamedDeclaration" || ancestor.type === "ExportDefaultDeclaration") {
      return true;
    }
  }
  return false;
}

function allowInterfaceJsDoc(context) {
  const [options] = context.options;
  return typeof options === "object" && options !== null && options.allowInterfaceJsDoc === true;
}

function leadsTheFile(comment, program) {
  if (!isJsDoc(comment)) {
    return false;
  }
  if (program.body.length === FIRST) {
    return true;
  }
  const [firstCode] = program.body;
  return comment.range[END] <= firstCode.range[START];
}

function jsDocVisitors(context, allowed) {
  function allowLastJsDocBefore(node) {
    const jsDocs = context.sourceCode.getCommentsBefore(node).filter((comment) => isJsDoc(comment));
    if (jsDocs.length > FIRST) {
      allowed.add(jsDocs.at(-END));
    }
  }
  const visitors = {
    ExportDefaultDeclaration: allowLastJsDocBefore,
    ExportNamedDeclaration: allowLastJsDocBefore,
    Program(program) {
      const first = context.sourceCode.getAllComments().find((comment) => !isShebang(comment));
      if (typeof first === "object" && leadsTheFile(first, program)) {
        allowed.add(first);
      }
    },
  };
  for (const type of DOCUMENTABLE) {
    visitors[type] = (node) => {
      if (isExported(node)) {
        allowLastJsDocBefore(node);
      }
    };
  }
  return visitors;
}

function create(context) {
  const allowed = new Set();
  function exempt(comment) {
    return isShebang(comment) || DIRECTIVE.test(comment.value) || allowed.has(comment);
  }
  const report = {
    "Program:exit"() {
      const removal = removeComment(context.sourceCode.text);
      for (const comment of context.sourceCode.getAllComments().filter((each) => !exempt(each))) {
        context.report({
          loc: comment.loc,
          messageId: "comment",
          suggest: [{ fix: removal(comment), messageId: "remove" }],
        });
      }
    },
  };
  if (!allowInterfaceJsDoc(context)) {
    return report;
  }
  return { ...jsDocVisitors(context, allowed), ...report };
}

const rule = {
  create,
  meta: {
    hasSuggestions: true,
    messages: {
      comment: "Delete this comment: a tautology, excuse, or stale note goes; a decision record moves to an ADR.",
      remove: "Delete the comment.",
    },
    schema: [{ additionalProperties: false, properties: { allowInterfaceJsDoc: { type: "boolean" } }, type: "object" }],
    type: "suggestion",
  },
};

export default rule;
