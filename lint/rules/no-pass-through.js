const NONE = 0;

function reExport(node) {
  return (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && node.source !== null;
}

function ownModule(node) {
  return node.source.value.startsWith("./");
}

function create(context) {
  return {
    Program(program) {
      const { body } = program;
      const forwardsOnly = body.every((node) => reExport(node));
      if (body.length > NONE && forwardsOnly && !body.some((node) => ownModule(node))) {
        context.report({ messageId: "passThrough", node: program });
      }
    },
  };
}

const rule = {
  create,
  meta: {
    messages: {
      passThrough:
        "This entry point only forwards another module. Import that module directly, or give this one behaviour of its own.",
    },
    schema: [],
    type: "problem",
  },
};

export default rule;
