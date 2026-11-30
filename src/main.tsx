import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { WorkDagPrototype } from "./prototype/work-dag-prototype";
import "./index.css";

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("index.html is missing the #root element");

const isPrototype = import.meta.env.DEV && window.location.pathname.startsWith("/prototype/work-dag");

createRoot(rootElement).render(
  <StrictMode>{isPrototype ? <WorkDagPrototype /> : <App />}</StrictMode>,
);
