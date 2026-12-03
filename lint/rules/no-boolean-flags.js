const MAX_FLAGS = 1;
const FLAG_NAME = /^(?:is|has)[A-Z]/u;

function propertyName(property) {
  const { computed, key } = property;
  if (key.type === "Identifier" && !computed) {
    return key.name;
  }
  if (key.type === "Literal" && typeof key.value === "string") {
    return key.value;
  }
  return "";
}

function isBooleanFlag(member) {
  if (member.type !== "TSPropertySignature") {
    return false;
  }
  const { typeAnnotation = null } = member;
  return (
    typeAnnotation !== null &&
    typeAnnotation.typeAnnotation.type === "TSBooleanKeyword" &&
    FLAG_NAME.test(propertyName(member))
  );
}

function create(context) {
  function checkMembers(node, members) {
    if (members.filter((member) => isBooleanFlag(member)).length > MAX_FLAGS) {
      context.report({ messageId: "booleanFlags", node });
    }
  }

  return {
    TSInterfaceBody(node) {
      checkMembers(node, node.body);
    },
    TSTypeLiteral(node) {
      checkMembers(node, node.members);
    },
  };
}

const rule = {
  create,
  meta: {
    messages: {
      booleanFlags:
        'These is/has booleans can contradict each other. Model the state as one discriminated union, for example { status: "loading" } | { status: "done"; data: T }.',
    },
    schema: [],
    type: "problem",
  },
};

export default rule;
