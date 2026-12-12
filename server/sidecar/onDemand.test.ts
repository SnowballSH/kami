import { describe, expect, it } from "vitest";
import type { SidecarCapabilities } from "./health";
import { OnDemandSidecar, type StartableSidecar } from "./onDemand";

const CAPABLE: SidecarCapabilities = { eye: true, handwriting: true };

class FakeSidecar implements StartableSidecar {
  readonly url = "http://127.0.0.1:8790";
  starts = 0;
  stops = 0;
  running = false;
  comesUp = true;
  #up: (capabilities: SidecarCapabilities | null) => void = () => {};
  loads: Promise<SidecarCapabilities | null> | null = null;

  start(): void {
    if (this.running) return;
    this.running = true;
    this.starts += 1;
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.stops += 1;
    this.#up(null);
  }

  whenUp(): Promise<SidecarCapabilities | null> {
    if (this.loads !== null) return this.loads;
    return Promise.resolve(this.running && this.comesUp ? CAPABLE : null);
  }

  /** Makes the next start take until `finishLoading` is called. */
  loadSlowly(): void {
    this.loads = new Promise((resolve) => {
      this.#up = resolve;
    });
  }

  finishLoading(): void {
    this.#up(CAPABLE);
    this.loads = null;
  }
}

const IDLE_MS = 20;
const quiet = { idleMs: IDLE_MS, log: () => {} };

const until = async (condition: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 200 && !condition(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(condition()).toBe(true);
};

const pastIdle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, IDLE_MS * 3));

describe("OnDemandSidecar", () => {
  it("starts nothing until something needs the sidecar", async () => {
    const sidecar = new FakeSidecar();
    const onDemand = new OnDemandSidecar(sidecar, quiet);
    await pastIdle();
    expect(sidecar.starts).toBe(0);
    expect(await onDemand.whenUp(async () => "read")).toBe("read");
    expect(sidecar.starts).toBe(1);
    await onDemand.close();
  });

  it("shares one start between requests that arrive together", async () => {
    const sidecar = new FakeSidecar();
    sidecar.loadSlowly();
    const onDemand = new OnDemandSidecar(sidecar, quiet);
    const answers = Promise.all([
      onDemand.whenUp(async () => 1),
      onDemand.whenUp(async () => 2),
      onDemand.whenUp(async () => 3),
    ]);
    await until(() => sidecar.starts === 1);
    sidecar.finishLoading();
    expect(await answers).toEqual([1, 2, 3]);
    expect(sidecar.starts).toBe(1);
    await onDemand.close();
  });

  it("stops the sidecar once it has gone unused, and starts it again when needed", async () => {
    const sidecar = new FakeSidecar();
    const lines: string[] = [];
    const onDemand = new OnDemandSidecar(sidecar, {
      idleMs: IDLE_MS,
      log: (line) => lines.push(line),
    });
    await onDemand.whenUp(async () => {});
    expect(sidecar.running).toBe(true);
    await until(() => sidecar.stops === 1);
    expect(lines).toContain("sidecar: unused for 0.02 s, stopping until it is needed again");
    expect(await onDemand.whenUp(async () => "again")).toBe("again");
    expect(sidecar.starts).toBe(2);
    await onDemand.close();
  });

  it("keeps the sidecar while a request is using it, however long that takes", async () => {
    const sidecar = new FakeSidecar();
    const onDemand = new OnDemandSidecar(sidecar, quiet);
    let finish: () => void = () => {};
    const slow = onDemand.whenUp(() => new Promise<void>((resolve) => (finish = resolve)));
    await pastIdle();
    expect(sidecar.stops).toBe(0);
    await onDemand.whenUp(async () => {});
    await pastIdle();
    expect(sidecar.stops).toBe(0);
    finish();
    await slow;
    await until(() => sidecar.stops === 1);
    await onDemand.close();
  });

  it("answers at once without the sidecar while it is not up, and starts it for next time", async () => {
    const sidecar = new FakeSidecar();
    sidecar.loadSlowly();
    const onDemand = new OnDemandSidecar(sidecar, quiet);
    let asked = 0;
    const ask = async (): Promise<string> => {
      asked += 1;
      return "eye";
    };
    expect(await onDemand.ifUp(ask)).toBeNull();
    expect(await onDemand.ifUp(ask)).toBeNull();
    await until(() => sidecar.starts === 1);
    expect(asked).toBe(0);
    sidecar.finishLoading();
    expect(await onDemand.whenUp(ask)).toBe("eye");
    expect(await onDemand.ifUp(ask)).toBe("eye");
    expect(sidecar.starts).toBe(1);
    await onDemand.close();
  });

  it("answers null when the sidecar does not come up, and tries again next time", async () => {
    const sidecar = new FakeSidecar();
    sidecar.comesUp = false;
    const lines: string[] = [];
    const onDemand = new OnDemandSidecar(sidecar, {
      idleMs: IDLE_MS,
      log: (line) => lines.push(line),
    });
    expect(await onDemand.whenUp(async () => "read")).toBeNull();
    expect(lines).toContain("sidecar: did not come up; the next request tries again");
    await until(() => !sidecar.running);
    sidecar.comesUp = true;
    expect(await onDemand.whenUp(async () => "read")).toBe("read");
    expect(sidecar.starts).toBe(2);
    await onDemand.close();
  });

  it("stops waiting when the request is abandoned, leaving the start to finish", async () => {
    const sidecar = new FakeSidecar();
    sidecar.loadSlowly();
    const onDemand = new OnDemandSidecar(sidecar, { ...quiet, idleMs: 10_000 });
    const gone = new AbortController();
    const abandoned = onDemand.whenUp(async () => "read", gone.signal);
    gone.abort();
    expect(await abandoned).toBeNull();
    sidecar.finishLoading();
    expect(await onDemand.whenUp(async () => "read")).toBe("read");
    expect(sidecar.starts).toBe(1);
    await onDemand.close();
  });

  it("stops the sidecar for good when closed", async () => {
    const sidecar = new FakeSidecar();
    const onDemand = new OnDemandSidecar(sidecar, quiet);
    await onDemand.whenUp(async () => {});
    await onDemand.close();
    expect(sidecar.running).toBe(false);
    expect(await onDemand.whenUp(async () => "read")).toBeNull();
    expect(sidecar.starts).toBe(1);
  });

  it("is the way to endpoints of its own sidecar only", () => {
    const onDemand = new OnDemandSidecar(new FakeSidecar(), quiet);
    expect(onDemand.serving({ url: "http://127.0.0.1:8790" })).toBe(onDemand);
    expect(onDemand.serving({ url: "http://127.0.0.1:8790/complete" })).toBe(onDemand);
    expect(onDemand.serving({ url: "https://eye.test" })).toBeNull();
    expect(onDemand.serving(null)).toBeNull();
  });
});
