import { createContext, useContext } from "react";

/** Template commands a canvas offers its Markdown editors, such as the `/template` command. */
export interface CanvasTemplateCommands {
  /** Opens the template picker; the chosen template is placed below the block being edited. */
  readonly requestInsert: () => void;
}

/** Provided by an editable canvas that has template services; absent otherwise. */
export const CanvasTemplateContext = createContext<CanvasTemplateCommands | undefined>(undefined);

export function useCanvasTemplateCommands(): CanvasTemplateCommands | undefined {
  return useContext(CanvasTemplateContext);
}
