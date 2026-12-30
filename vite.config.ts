import { defineConfig } from "vite";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { tstackUi } from "tstack-ui-kit/vite";

export default defineConfig({
  build: {
    outDir: "dist/web",
  },
  plugins: [react(), ...tstackUi()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
