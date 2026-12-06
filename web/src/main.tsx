import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import { applyTheme, THEME } from "./theme.ts";

applyTheme();
if (THEME.mode === "auto") {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme());
}

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
