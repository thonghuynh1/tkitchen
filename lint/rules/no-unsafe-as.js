const NONE = 0;
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function isConst(node) {
  return (
    node.typeAnnotation.type === "TSTypeReference" &&
    node.typeAnnotation.typeName.type === "Identifier" &&
    node.typeAnnotation.typeName.name === "const"
  );
}

function isGeneric(node) {
  return (
    FUNCTIONS.has(node.type) &&
    typeof node.typeParameters === "object" &&
    node.typeParameters !== null &&
    node.typeParameters.params.length > NONE
  );
}

function insideGeneric(node) {
  for (let ancestor = node.parent; typeof ancestor === "object" && ancestor !== null; ancestor = ancestor.parent) {
    if (isGeneric(ancestor)) {
      return true;
    }
  }
  return false;
}

function create(context) {
  function check(node) {
    if (!isConst(node) && !insideGeneric(node)) {
      context.report({ messageId: "assertion", node });
    }
  }
  return { TSAsExpression: check, TSTypeAssertion: check };
}

const rule = {
  create,
  meta: {
    messages: {
      assertion: "Narrow the type instead of asserting it. Assertions are allowed only inside a generic function.",
    },
    schema: [],
    type: "problem",
  },
};

export default rule;
