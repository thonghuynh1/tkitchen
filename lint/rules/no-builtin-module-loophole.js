const LOADER = "getBuiltinModule";

function propertyName(node) {
  const { computed, property } = node;
  if (property.type === "Identifier" && !computed) {
    return property.name;
  }
  if (property.type === "Literal" && typeof property.value === "string") {
    return property.value;
  }
  return "";
}

function isProcess(node) {
  if (node.type === "Identifier") {
    return node.name === "process";
  }
  return (
    node.type === "MemberExpression" &&
    node.object.type === "Identifier" &&
    node.object.name === "globalThis" &&
    propertyName(node) === "process"
  );
}

function create(context) {
  return {
    MemberExpression(node) {
      if (propertyName(node) === LOADER && isProcess(node.object)) {
        context.report({ messageId: "loophole", node });
      }
    },
  };
}

const rule = {
  create,
  meta: {
    messages: {
      loophole:
        "process.getBuiltinModule loads a Node built-in past import/no-nodejs-modules. Import it in a file that rule allows (an adapter), or add a reasoned opt-out to docs/lint-opt-outs.md.",
    },
    schema: [],
    type: "problem",
  },
};

export default rule;
