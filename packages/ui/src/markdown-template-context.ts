import type { MarkdownTemplate } from "@squillpad/core-model";
import { createContext, useContext } from "react";

/** Project Markdown templates that Markdown editors offer in the slash menu. */
export interface MarkdownTemplateServices {
  readonly templates: readonly MarkdownTemplate[];
  /** Title of the page being edited, for `{{title}}`. */
  readonly pageTitle: string;
  /** Opens the template manager; absent when the viewer cannot change templates. */
  readonly manage?: () => void;
}

export const MarkdownTemplateContext = createContext<MarkdownTemplateServices | undefined>(
  undefined,
);

export function useMarkdownTemplates(): MarkdownTemplateServices | undefined {
  return useContext(MarkdownTemplateContext);
}
