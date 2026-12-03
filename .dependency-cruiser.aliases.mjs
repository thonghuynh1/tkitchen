import path from "node:path";

const config = {
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
};

export default config;
