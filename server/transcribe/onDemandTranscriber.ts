import type { Stroke } from "../../src/core/geometry";
import type { SidecarAccess } from "../sidecar/onDemand";
import type { HandwritingTranscriber, TranscribeOptions, Transcript } from "./types";

/** A sidecar reader whose sidecar runs only while used: its check and its reads start it first. */
export class OnDemandTranscriber implements HandwritingTranscriber {
  readonly #reader: HandwritingTranscriber;
  readonly #sidecar: SidecarAccess;

  constructor(reader: HandwritingTranscriber, sidecar: SidecarAccess) {
    this.#reader = reader;
    this.#sidecar = sidecar;
  }

  get ready(): boolean {
    return this.#reader.ready;
  }

  async warmUp(): Promise<boolean> {
    return (await this.#sidecar.whenUp(() => this.#reader.warmUp())) ?? false;
  }

  transcribe(
    strokes: readonly Stroke[],
    options: TranscribeOptions = {},
  ): Promise<Transcript | null> {
    if (strokes.length === 0) return Promise.resolve(null);
    return this.#sidecar.whenUp(() => this.#reader.transcribe(strokes, options), options.signal);
  }
}

/**
 * Puts a transcriber's start-up check off until the first note: it counts as ready until that
 * check has run and says otherwise, so `/api/transcribe` is offered without anything being started.
 */
export class CheckedOnFirstRead implements HandwritingTranscriber {
  readonly #transcriber: HandwritingTranscriber;
  readonly #onChecked: (ready: boolean) => void;
  #checking: Promise<boolean> | null = null;
  #checked = false;

  constructor(transcriber: HandwritingTranscriber, onChecked: (ready: boolean) => void = () => {}) {
    this.#transcriber = transcriber;
    this.#onChecked = onChecked;
  }

  get ready(): boolean {
    return !this.#checked || this.#transcriber.ready;
  }

  warmUp(): Promise<boolean> {
    this.#checking ??= this.#transcriber.warmUp().then((ready) => {
      this.#checked = true;
      this.#onChecked(ready);
      return ready;
    });
    return this.#checking;
  }

  async transcribe(
    strokes: readonly Stroke[],
    options?: TranscribeOptions,
  ): Promise<Transcript | null> {
    if (strokes.length === 0) return null;
    return (await this.warmUp()) ? this.#transcriber.transcribe(strokes, options) : null;
  }
}
