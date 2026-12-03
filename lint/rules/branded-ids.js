const ID = /^(?:id|.+Id)$/u;
const BARE = new Map([
  ["TSStringKeyword", "string"],
  ["TSNumberKeyword", "number"],
]);

function annotationOf(node) {
  if (typeof node.typeAnnotation !== "object" || node.typeAnnotation === null) {
    return "";
  }
  return node.typeAnnotation.typeAnnotation.type;
}

function create(context) {
  function check(node, name) {
    const annotation = annotationOf(node);
    if (ID.test(name) && BARE.has(annotation)) {
      context.report({ data: { name, type: BARE.get(annotation) }, messageId: "bare", node });
    }
  }
  function checkKey(node) {
    if (node.key.type === "Identifier") {
      check(node, node.key.name);
    }
  }
  return {
    Identifier(node) {
      check(node, node.name);
    },
    PropertyDefinition: checkKey,
    TSPropertySignature: checkKey,
  };
}

const rule = {
  create,
  meta: {
    messages: { bare: "'{{name}}' is an ID typed as a bare {{type}}. Give it a branded type." },
    schema: [],
    type: "problem",
  },
};

export default rule;
