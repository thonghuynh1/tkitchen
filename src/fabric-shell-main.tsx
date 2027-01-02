import { ThemeProvider, applyStoredTheme } from "tstack-ui-kit";
import { FabricShell } from "./fabric-shell";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

applyStoredTheme();

const rootElement = document.querySelector("#root");
if (rootElement === null) {
  throw new Error("fabric-shell.html is missing the #root element");
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <FabricShell />
    </ThemeProvider>
  </StrictMode>,
);
