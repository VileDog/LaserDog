// A panel's dialog, in the main window also when the panel is in the panels' own window, which is too narrow for one.
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { WinContext, useWin } from "../lib/panelsWindow";

export function InMainWindow({ children }: { children: ReactNode }) {
  if (useWin() === window) return children;
  return createPortal(<WinContext.Provider value={window}>{children}</WinContext.Provider>, document.body);
}
