const rule = {
  create(context) {
    return {
      ForStatement(node) {
        if (node.test === null) {
          context.report({ messageId: "unboundedFor", node });
        }
      },
    };
  },
  meta: {
    messages: {
      unboundedFor:
        "This loop has no exit condition. Give it a bound: a counter, a maximum number of attempts, or a deadline.",
    },
    schema: [],
    type: "problem",
  },
};

export default rule;
