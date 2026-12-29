const OPTIONS_INDEX = 1;
const MIN_RETRIES = 20;
const MIN_RETRY_DELAY_MS = 100;

function isRmCallee(callee) {
  if (callee.type === "Identifier") {
    return callee.name === "rmSync";
  }
  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier" &&
    callee.property.name === "rmSync"
  );
}

function keyNameOf(key) {
  if (key.type === "Identifier") {
    return key.name;
  }
  if (key.type === "Literal" && typeof key.value === "string") {
    return key.value;
  }
  return "";
}

function propertyKeyName(property) {
  if (property.type !== "Property" || property.computed) {
    return "";
  }
  return keyNameOf(property.key);
}

function findProperty(objectNode, name) {
  return objectNode.properties.find((prop) => propertyKeyName(prop) === name) ?? null;
}

function isTrueLiteral(node) {
  return node !== null && node.type === "Literal" && node.value === true;
}

function isNumberBelow(node, minimum) {
  return node.type === "Literal" && typeof node.value === "number" && node.value < minimum;
}

function hasLowBudget(maxRetries, retryDelay) {
  return isNumberBelow(maxRetries.value, MIN_RETRIES) || isNumberBelow(retryDelay.value, MIN_RETRY_DELAY_MS);
}

function reportRetryBudget(context, node, optionsNode) {
  const maxRetries = findProperty(optionsNode, "maxRetries");
  const retryDelay = findProperty(optionsNode, "retryDelay");
  if (maxRetries === null || retryDelay === null) {
    context.report({ messageId: "missingRetryBudget", node });
    return;
  }
  if (hasLowBudget(maxRetries, retryDelay)) {
    context.report({ messageId: "lowRetryBudget", node });
  }
}

function checkRecursiveOptions(context, node, optionsNode) {
  const recursive = findProperty(optionsNode, "recursive");
  if (recursive !== null && isTrueLiteral(recursive.value)) {
    reportRetryBudget(context, node, optionsNode);
  }
}

function create(context) {
  return {
    CallExpression(node) {
      if (!isRmCallee(node.callee)) {
        return;
      }
      const optionsNode = node.arguments[OPTIONS_INDEX] ?? null;
      if (optionsNode !== null && optionsNode.type === "ObjectExpression") {
        checkRecursiveOptions(context, node, optionsNode);
      }
    },
  };
}

const rule = {
  create,
  meta: {
    messages: {
      lowRetryBudget:
        "Recursive rmSync needs maxRetries >= 20 and retryDelay >= 100 for Windows EPERM safety. Use removeTempDirSync.",
      missingRetryBudget:
        "Recursive rmSync must set maxRetries and retryDelay for Windows EPERM safety. Use removeTempDirSync.",
    },
    schema: [],
    type: "problem",
  },
};

export default rule;
