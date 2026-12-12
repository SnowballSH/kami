/** The managed sidecar kept only while something uses it (`KAMI_SIDECAR=lazy`); see server/README.md. */
import type { AuthenticatedEndpoint } from "../http/endpoint";
import type { SidecarCapabilities } from "./health";

/** How requests reach a sidecar that may not be running. */
export interface SidecarAccess {
  /**
   * Runs `task` with the sidecar up, starting it and waiting for it first if need be; the sidecar is
   * not stopped while `task` runs. Null when it does not come up, or `signal` aborts the wait.
   */
  whenUp<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T | null>;
  /**
   * Runs `task` only if the sidecar is up now. Otherwise answers null at once and starts the
   * sidecar in the background, for callers with a fallback and no time to wait.
   */
  ifUp<T>(task: () => Promise<T>): Promise<T | null>;
}

/** The part of `SidecarSupervisor` this needs. */
export interface StartableSidecar {
  readonly url: string;
  start(): void;
  stop(graceMs?: number): Promise<void>;
  whenUp(timeoutMs?: number, pollMs?: number): Promise<SidecarCapabilities | null>;
}

export interface OnDemandOptions {
  /** Stopped once this long has passed with nothing using it. */
  readonly idleMs: number;
  /** How long a start may take before it is given up (and tried again by the next request). */
  readonly wakeTimeoutMs: number;
  readonly pollMs: number;
  readonly stopGraceMs: number;
  readonly log: (line: string) => void;
}

const DEFAULTS: Omit<OnDemandOptions, "idleMs"> = {
  wakeTimeoutMs: 120_000,
  pollMs: 250,
  stopGraceMs: 1_500,
  log: console.log,
};

const unlessAborted = <T>(settling: Promise<T>, signal?: AbortSignal): Promise<T | null> =>
  signal === undefined
    ? settling
    : Promise.race([
        settling,
        new Promise<null>((resolve) => {
          if (signal.aborted) resolve(null);
          else signal.addEventListener("abort", () => resolve(null), { once: true });
        }),
      ]);

export class OnDemandSidecar implements SidecarAccess {
  readonly #sidecar: StartableSidecar;
  readonly #options: OnDemandOptions;
  #users = 0;
  #up = false;
  #waking: Promise<boolean> | null = null;
  #stopping: Promise<void> | null = null;
  #idle: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by every stop, so a start that a stop overtook knows not to touch the state. */
  #generation = 0;
  #closed = false;

  constructor(
    sidecar: StartableSidecar,
    options: Pick<OnDemandOptions, "idleMs"> & Partial<OnDemandOptions>,
  ) {
    this.#sidecar = sidecar;
    this.#options = { ...DEFAULTS, ...options };
  }

  /** This, for an endpoint the managed sidecar serves; null for one that lives elsewhere. */
  serving(endpoint: AuthenticatedEndpoint | null): SidecarAccess | null {
    return endpoint?.url.startsWith(this.#sidecar.url) === true ? this : null;
  }

  async whenUp<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T | null> {
    if (this.#closed) return null;
    this.#users += 1;
    this.#cancelIdleStop();
    try {
      return (await unlessAborted(this.#wake(), signal)) === true ? await task() : null;
    } finally {
      this.#users -= 1;
      this.#stopWhenIdle();
    }
  }

  ifUp<T>(task: () => Promise<T>): Promise<T | null> {
    if (this.#up) return this.whenUp(task);
    void this.whenUp(async () => {});
    return Promise.resolve(null);
  }

  /** Stops the sidecar for good: the server is shutting down. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#cancelIdleStop();
    await this.#stop();
  }

  #wake(): Promise<boolean> {
    this.#waking ??= this.#start();
    return this.#waking;
  }

  async #start(): Promise<boolean> {
    const generation = this.#generation;
    const { log, wakeTimeoutMs, pollMs } = this.#options;
    await this.#stopping;
    if (generation !== this.#generation) return false;
    log("sidecar: starting, something needs it");
    this.#sidecar.start();
    const capabilities = await this.#sidecar.whenUp(wakeTimeoutMs, pollMs);
    if (generation !== this.#generation) return false;
    if (capabilities === null) {
      log("sidecar: did not come up; the next request tries again");
      void this.#stop();
      return false;
    }
    this.#up = true;
    return true;
  }

  #stop(): Promise<void> {
    this.#generation += 1;
    this.#up = false;
    this.#waking = null;
    const stopping = (this.#stopping ?? Promise.resolve())
      .then(() => this.#sidecar.stop(this.#options.stopGraceMs))
      .finally(() => {
        if (this.#stopping === stopping) this.#stopping = null;
      });
    this.#stopping = stopping;
    return stopping;
  }

  #stopWhenIdle(): void {
    if (this.#users > 0 || this.#waking === null || this.#closed) return;
    const { idleMs, log } = this.#options;
    this.#idle = setTimeout(() => {
      this.#idle = null;
      if (this.#users > 0) return;
      log(`sidecar: unused for ${idleMs / 1000} s, stopping until it is needed again`);
      void this.#stop();
    }, idleMs);
    this.#idle.unref?.();
  }

  #cancelIdleStop(): void {
    if (this.#idle !== null) clearTimeout(this.#idle);
    this.#idle = null;
  }
}
