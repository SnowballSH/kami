import { describe, expect, it } from "vitest";
import type { Stroke } from "../../src/core/geometry";
import type { SidecarAccess } from "../sidecar/onDemand";
import { CheckedOnFirstRead, OnDemandTranscriber } from "./onDemandTranscriber";
import type { HandwritingTranscriber, Transcript } from "./types";

const WORDS: readonly Stroke[] = [
  [
    { x: 0, y: 0 },
    { x: 0, y: 40 },
  ],
];

class FakeReader implements HandwritingTranscriber {
  ready = false;
  checks = 0;
  reads = 0;

  constructor(private readonly passes: boolean) {}

  async warmUp(): Promise<boolean> {
    this.checks += 1;
    this.ready = this.passes;
    return this.passes;
  }

  async transcribe(): Promise<Transcript | null> {
    this.reads += 1;
    return { text: "HI" };
  }
}

const access = (up: boolean): SidecarAccess & { uses: number } => ({
  uses: 0,
  async whenUp(task) {
    this.uses += 1;
    return up ? task() : null;
  },
  ifUp: async () => null,
});

describe("OnDemandTranscriber", () => {
  it("has the sidecar started for its check and for every read", async () => {
    const reader = new FakeReader(true);
    const sidecar = access(true);
    const onDemand = new OnDemandTranscriber(reader, sidecar);
    expect(await onDemand.warmUp()).toBe(true);
    expect(await onDemand.transcribe(WORDS)).toEqual({ text: "HI" });
    expect(sidecar.uses).toBe(2);
    expect(onDemand.ready).toBe(true);
  });

  it("fails its check and reads nothing when the sidecar does not come up", async () => {
    const reader = new FakeReader(true);
    const onDemand = new OnDemandTranscriber(reader, access(false));
    expect(await onDemand.warmUp()).toBe(false);
    expect(await onDemand.transcribe(WORDS)).toBeNull();
    expect(reader.checks + reader.reads).toBe(0);
  });

  it("does not start the sidecar for an empty page", async () => {
    const sidecar = access(true);
    expect(await new OnDemandTranscriber(new FakeReader(true), sidecar).transcribe([])).toBeNull();
    expect(sidecar.uses).toBe(0);
  });
});

describe("CheckedOnFirstRead", () => {
  it("counts as ready, unchecked, until the first note runs the check once", async () => {
    const reader = new FakeReader(true);
    const outcomes: boolean[] = [];
    const deferred = new CheckedOnFirstRead(reader, (ready) => outcomes.push(ready));
    expect(deferred.ready).toBe(true);
    expect(reader.checks).toBe(0);
    const [first, second] = await Promise.all([
      deferred.transcribe(WORDS),
      deferred.transcribe(WORDS),
    ]);
    expect([first, second]).toEqual([{ text: "HI" }, { text: "HI" }]);
    expect(reader.checks).toBe(1);
    expect(outcomes).toEqual([true]);
    expect(deferred.ready).toBe(true);
  });

  it("is no longer ready once the check has failed", async () => {
    const reader = new FakeReader(false);
    const deferred = new CheckedOnFirstRead(reader);
    expect(await deferred.transcribe(WORDS)).toBeNull();
    expect(deferred.ready).toBe(false);
    expect(reader.reads).toBe(0);
  });

  it("checks nothing for an empty page", async () => {
    const reader = new FakeReader(true);
    expect(await new CheckedOnFirstRead(reader).transcribe([])).toBeNull();
    expect(reader.checks).toBe(0);
  });
});
