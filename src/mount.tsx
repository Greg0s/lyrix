import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

/**
 * Renders the game into the page. React DOM and the whole game are this
 * module's chunk, loaded by main.tsx once the round has been asked for: see
 * main.tsx for why they are not in its own.
 */
export function mount(rootElement: HTMLElement): void {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
