import type { MarkdownColorStyle } from "@squillpad/core-model";
import type { CSSProperties } from "react";

/** CSS variables for a text box's font size and, when it has one, its color style. */
export function markdownAppearanceVariables(
  fontSize: number,
  colorStyle: MarkdownColorStyle | undefined,
  theme: "light" | "dark",
): CSSProperties {
  return {
    "--markdown-font-size": `${fontSize}px`,
    ...(colorStyle === undefined
      ? {}
      : Object.fromEntries(
          Object.entries(colorStyle.colors).map(([key, value]) => [
            `--markdown-color-${key}`,
            value[theme],
          ]),
        )),
  } as CSSProperties;
}
