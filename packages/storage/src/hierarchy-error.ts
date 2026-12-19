/** Error raised when a hierarchy command is invalid or unsafe. */
export class HierarchyError extends Error {
  readonly code: "confirmation-required" | "conflict" | "not-found" | "invalid-order";

  constructor(
    code: "confirmation-required" | "conflict" | "not-found" | "invalid-order",
    message: string,
  ) {
    super(message);
    this.name = "HierarchyError";
    this.code = code;
  }
}
