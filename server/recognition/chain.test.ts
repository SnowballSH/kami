import { describe, expect, it } from "vitest";
import type { FetchLike } from "../http/endpoint";
import { createRecognizerChain } from "./chain";
import type { InProcessSketchRanker, RankOptions, Reading } from "./types";

const SIDECAR = "http://127.0.0.1:8790";
const SKETCH = [[{ x: 0, y: 0 }]];
const FROM_KNN: Reading = { ranking: [{ category: "circle", confidence: 0.5 }], certainAbove: 0.8 };

const down: FetchLike = async () => {
  throw new TypeError("connection refused");
};

class RecordingKnn implements InProcessSketchRanker {
  readonly asked: (RankOptions | undefined)[] = [];

  read(_strokes: unknown, options?: RankOptions): Reading {
    this.asked.push(options);
    return FROM_KNN;
  }
}

describe("createRecognizerChain", () => {
  it("is the k-NN alone when no sidecar is configured", async () => {
    const chain = createRecognizerChain(null, new RecordingKnn(), { fetchFn: down });
    expect(await chain.recognizer.read(SKETCH)).toEqual(FROM_KNN);
    expect(await chain.describe()).toContain("not configured");
  });

  it("gives the sidecar's reading, certainty floor included, when it answers", async () => {
    const answering: FetchLike = async () =>
      Response.json({ labels: ["cake"], probs: [0.93], certainAbove: 0.85 });
    const chain = createRecognizerChain({ url: SIDECAR }, new RecordingKnn(), {
      fetchFn: answering,
      log: () => {},
    });
    expect(await chain.recognizer.read(SKETCH)).toEqual({
      ranking: [{ category: "cake", confidence: 0.93 }],
      certainAbove: 0.85,
    });
  });

  it("falls back to the k-NN when the configured sidecar is down", async () => {
    const chain = createRecognizerChain({ url: SIDECAR }, new RecordingKnn(), {
      fetchFn: down,
      log: () => {},
    });
    expect(await chain.recognizer.read(SKETCH)).toEqual(FROM_KNN);
    expect(await chain.describe()).toBe("eye: not running, using k-NN");
  });

  it("asks an on-demand sidecar only while it is up, and the k-NN alone otherwise", async () => {
    let up = false;
    let woken = 0;
    const answering: FetchLike = async () => Response.json({ labels: ["cake"], probs: [0.93] });
    const knn = new RecordingKnn();
    const lines: string[] = [];
    const chain = createRecognizerChain({ url: SIDECAR }, knn, {
      fetchFn: answering,
      log: (line) => lines.push(line),
      onDemand: {
        whenUp: async (task) => task(),
        ifUp: async (task) => {
          if (up) return task();
          woken += 1;
          return null;
        },
      },
    });
    expect(await chain.describe()).toContain("starts with the first sketch");
    for (let sketch = 0; sketch < 5; sketch += 1) {
      expect(await chain.recognizer.read(SKETCH)).toEqual(FROM_KNN);
    }
    expect(woken).toBe(5);
    expect(lines).toEqual([]);
    up = true;
    expect((await chain.recognizer.read(SKETCH)).ranking[0]?.category).toBe("cake");
    expect(knn.asked).toHaveLength(5);
  });

  it.each([
    ["no sidecar is configured", null],
    ["the configured sidecar is down", { url: SIDECAR }],
  ])("tells the k-NN the sketch is still under the pen when %s", async (_case, sidecar) => {
    const knn = new RecordingKnn();
    const chain = createRecognizerChain(sidecar, knn, { fetchFn: down, log: () => {} });
    await chain.recognizer.read(SKETCH, { partial: true });
    expect(knn.asked).toEqual([{ partial: true }]);
  });
});
