import { defineConfig } from "vite";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { tstackUi } from "tstack-ui-kit/vite";

export default defineConfig({
  build: {
    outDir: "dist/web",
    rolldownOptions: {
      input: {
        "fabric-shell": path.resolve(import.meta.dirname, "fabric-shell.html"),
        index: path.resolve(import.meta.dirname, "index.html"),
      },
    },
  },
  plugins: [react(), ...tstackUi()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
