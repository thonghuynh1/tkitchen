const { createHash } = process.getBuiltinModule("node:crypto");

export const digest = createHash("sha256").digest("hex");
