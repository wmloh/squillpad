/** Finds the element a `#fragment` link points to: in its own text box first, then in `surface`. */
export function findMarkdownFragmentTarget(
  anchor: HTMLAnchorElement,
  surface: HTMLDivElement,
  href: string,
): HTMLElement | undefined {
  const encodedId = href.slice(1);
  if (encodedId.length === 0) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(encodedId);
  } catch {
    return undefined;
  }

  const markdownContent = anchor.closest<HTMLElement>(".markdown-content");
  const localTarget = [...(markdownContent?.querySelectorAll<HTMLElement>("[id]") ?? [])].find(
    (element) => element.id === id,
  );
  if (localTarget !== undefined) return localTarget;
  return [...surface.querySelectorAll<HTMLElement>("[id]")].find((element) => element.id === id);
}
