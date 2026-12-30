import "./index.css";
import { ThemeProvider, applyStoredTheme } from "tstack-ui-kit";
import { App } from "./app";
import { StrictMode } from "react";
import { WorkDagPrototype } from "./prototype/work-dag-prototype";
import { createRoot } from "react-dom/client";

function RootContent({ isPrototype }: { readonly isPrototype: boolean }): React.JSX.Element {
  if (isPrototype) {
    return <WorkDagPrototype />;
  }
  return <App />;
}

applyStoredTheme();

const rootElement = document.querySelector("#root");
if (rootElement === null) {
  throw new Error("index.html is missing the #root element");
}

const isPrototype = import.meta.env.DEV && globalThis.location.pathname.startsWith("/prototype/work-dag");

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <RootContent isPrototype={isPrototype} />
    </ThemeProvider>
  </StrictMode>,
);
