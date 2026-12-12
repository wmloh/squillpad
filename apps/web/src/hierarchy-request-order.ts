/**
 * Orders hierarchy responses by when their requests were issued, so a slow refresh cannot replace
 * the result of a newer command or refresh.
 */
export class HierarchyRequestOrder {
  #issued = 0;
  #applied = 0;
  #refreshBoundary = 0;
  #mutationsInFlight = 0;

  /** Starts a read-only refresh and returns its ticket. */
  beginRefresh(): number {
    return ++this.#issued;
  }

  /** Starts a mutation; refreshes issued before it or while it is in flight become stale. */
  beginMutation(): number {
    this.#mutationsInFlight += 1;
    this.#refreshBoundary = ++this.#issued;
    return this.#issued;
  }

  /** Ends a mutation started with {@link beginMutation}, whether or not it succeeded. */
  endMutation(): void {
    this.#mutationsInFlight = Math.max(0, this.#mutationsInFlight - 1);
    this.#refreshBoundary = this.#issued;
  }

  /** Claims the right to apply a refresh response; false means a newer state supersedes it. */
  acceptRefresh(ticket: number): boolean {
    if (this.#mutationsInFlight > 0 || ticket <= this.#refreshBoundary) return false;
    return this.#accept(ticket);
  }

  /** Claims the right to apply a mutation response; false means a newer response was applied. */
  acceptMutation(ticket: number): boolean {
    return this.#accept(ticket);
  }

  #accept(ticket: number): boolean {
    if (ticket <= this.#applied) return false;
    this.#applied = ticket;
    return true;
  }
}
