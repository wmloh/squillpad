/** Time LAN sharing may stay enabled with no remote browsers in Efficiency mode. */
export const LAN_AUTO_OFF_MS = 120_000;

export interface LanAutoOffState {
  readonly efficiencyMode: boolean;
  readonly sharingEnabled: boolean;
  readonly remoteBrowsers: number;
}

export interface LanAutoOffOptions {
  readonly delayMs?: number;
  /**
   * Disables sharing. It runs in the sharing transition order and must do nothing unless
   * `stillDue()` returns true at that point.
   */
  readonly expire: (stillDue: () => boolean) => Promise<void>;
  readonly onError?: (error: unknown) => void;
}

/** Owns the host deadline that turns off unused LAN sharing in Efficiency mode. */
export class LanAutoOff {
  readonly #options: LanAutoOffOptions;
  #state: LanAutoOffState = { efficiencyMode: false, sharingEnabled: false, remoteBrowsers: 0 };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #expiring = false;
  #generation = 0;
  #closed = false;

  constructor(options: LanAutoOffOptions) {
    this.#options = options;
  }

  get pending(): boolean {
    return this.#timer !== undefined;
  }

  update(change: Partial<LanAutoOffState>): void {
    this.#state = { ...this.#state, ...change };
    this.#reconcile();
  }

  close(): void {
    this.#closed = true;
    this.#reconcile();
  }

  #due(): boolean {
    const { efficiencyMode, sharingEnabled, remoteBrowsers } = this.#state;
    return !this.#closed && efficiencyMode && sharingEnabled && remoteBrowsers === 0;
  }

  #reconcile(): void {
    if (!this.#due()) {
      // Any interruption invalidates a running or in-flight countdown, so a return to the
      // due state always waits a fresh full period.
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#generation += 1;
      return;
    }
    if (this.#timer !== undefined || this.#expiring) return;
    const generation = ++this.#generation;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#expiring = true;
      this.#options
        .expire(() => generation === this.#generation && this.#due())
        .catch((error: unknown) => this.#options.onError?.(error))
        .finally(() => {
          this.#expiring = false;
          this.#reconcile();
        });
    }, this.#options.delayMs ?? LAN_AUTO_OFF_MS);
    this.#timer.unref?.();
  }
}
