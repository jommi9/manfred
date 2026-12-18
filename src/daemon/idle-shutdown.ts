/**
 * Stops browser-mode Manfred once no one uses it. A tab keeps an event stream
 * open for as long as it is open, so the server counts open requests: when
 * none are left, no agent works, and nothing has come in for the idle time,
 * it calls onIdle once.
 */
export interface IdleShutdownOptions {
  /** How long the server waits with nothing open before it stops. */
  idleMs: number;
  /** Something besides open requests that still needs the server, such as a running agent. */
  busy: () => boolean;
  onIdle: () => void;
  /** How often to look; defaults to a tenth of idleMs, at most a minute. */
  checkMs?: number;
  now?: () => number;
}

export class IdleShutdown {
  #open = 0;
  #lastActive: number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #fired = false;
  readonly #now: () => number;

  constructor(private readonly options: IdleShutdownOptions) {
    this.#now = options.now ?? Date.now;
    this.#lastActive = this.#now();
  }

  /** A request came in; call the returned function once it has closed. */
  opened(): () => void {
    this.#open += 1;
    this.#lastActive = this.#now();
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      this.#open -= 1;
      this.#lastActive = this.#now();
    };
  }

  start(): void {
    if (this.#timer) return;
    const checkMs = this.options.checkMs ?? Math.min(60_000, Math.max(1_000, Math.floor(this.options.idleMs / 10)));
    this.#timer = setInterval(() => this.check(), checkMs);
    this.#timer.unref?.();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Looks once; the timer calls this, and tests may too. */
  check(): void {
    if (this.#fired) return;
    const now = this.#now();
    if (this.#open > 0 || this.options.busy()) {
      this.#lastActive = now;
      return;
    }
    if (now - this.#lastActive < this.options.idleMs) return;
    this.#fired = true;
    this.stop();
    this.options.onIdle();
  }
}

/** Minutes from OHMYGAME_WEB_IDLE_MINUTES: 10 when unset, none (undefined) when 0 or invalid. */
export function webIdleShutdownMs(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return 10 * 60_000;
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : undefined;
}
