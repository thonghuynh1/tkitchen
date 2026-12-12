import { readFileSync } from "node:fs";

const CONTEXT_FILE = new URL("../../GLOSSARY.md", import.meta.url);
const TERM_LINE = /^\*\*(.+?)\*\*:\s*$/;
const AVOID_LINE = /^_Avoid_:\s*(.+)$/;
export function avoidedTerms(text) {
  const terms = [];
  let term = "";
  for (const line of text.split(/\r?\n/)) {
    const named = TERM_LINE.exec(line);
    if (named) term = named[1];
    const avoid = AVOID_LINE.exec(line);
    if (!avoid) continue;
    for (const item of avoid[1].replaceAll(/\([^)]*\)/g, "").split(",")) {
      const words = item.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) terms.push({ term, phrase: words.join(" "), words });
    }
  }
  return terms;
}

export function identifierWords(name) {
  return name
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_$-]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function sameWord(word, avoided) {
  return word === avoided || word === avoided + "s" || word === avoided + "es";
}

export function avoidedIn(name, terms) {
  const words = identifierWords(name);
  for (const avoided of terms) {
    for (let start = 0; start + avoided.words.length <= words.length; start++) {
      if (avoided.words.every((word, offset) => sameWord(words[start + offset], word))) return avoided;
    }
  }
  return undefined;
}

let cachedTerms;
function contextTerms() {
  cachedTerms ??= avoidedTerms(readFileSync(CONTEXT_FILE, "utf8"));
  return cachedTerms;
}

function declaredName(node) {
  if (!node) return undefined;
  if (node.type === "Identifier") return node;
  if (node.type === "AssignmentPattern") return declaredName(node.left);
  if (node.type === "TSParameterProperty") return declaredName(node.parameter);
  return undefined;
}

const contextTermsRule = {
  meta: {
    type: "suggestion",
    docs: { description: "Disallow identifiers that use a word GLOSSARY.md lists under _Avoid_." },
    schema: [],
    messages: { avoided: '"{{name}}" uses "{{phrase}}", which GLOSSARY.md avoids; the term is {{term}}.' },
  },
  create(context) {
    const terms = contextTerms();
    function check(node) {
      const id = declaredName(node);
      if (!id) return;
      const found = avoidedIn(id.name, terms);
      if (found)
        context.report({
          node: id,
          messageId: "avoided",
          data: { name: id.name, phrase: found.phrase, term: found.term },
        });
    }
    function checkKey(node) {
      if (!node.computed) check(node.key);
    }
    function checkParams(node) {
      for (const param of node.params ?? []) check(param);
    }
    return {
      VariableDeclarator: (node) => check(node.id),
      FunctionDeclaration: (node) => {
        check(node.id);
        checkParams(node);
      },
      FunctionExpression: checkParams,
      ArrowFunctionExpression: checkParams,
      ClassDeclaration: (node) => check(node.id),
      TSInterfaceDeclaration: (node) => check(node.id),
      TSTypeAliasDeclaration: (node) => check(node.id),
      TSEnumDeclaration: (node) => check(node.id),
      TSPropertySignature: checkKey,
      PropertyDefinition: checkKey,
      MethodDefinition: checkKey,
      TSMethodSignature: (node) => {
        checkKey(node);
        checkParams(node);
      },
    };
  },
};

export default contextTermsRule;
