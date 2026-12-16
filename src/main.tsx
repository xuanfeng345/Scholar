import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { ConfirmationHost } from "./components/ConfirmationHost";
import "./styles.css";
import "./workstation.css";
import "./reading.css";
import "./zotero.css";
import "./bilingual.css";
import "./questions.css";
import "./comfort.css";
import "./models.css";
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <ConfirmationHost />
    <App />
  </ErrorBoundary>,
);
