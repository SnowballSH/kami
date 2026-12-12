import type { Stroke } from "../../src/core/geometry";
import { type AuthenticatedEndpoint, endpointHeaders, type FetchLike } from "../http/endpoint";
import type { SidecarAccess } from "../sidecar/onDemand";

export interface BeautifyRequest {
  readonly strokes: readonly Stroke[];
  /** What the player called it; without one the model goes by what it sees. */
  readonly name?: string;
  /** 0–1: how boldly to tidy; the model's own default when left out. */
  readonly strength?: number;
}

/**
 * Turns a rough sketch into a better drawing of the same thing. The model lives in its own
 * process (KAMI_BEAUTIFY_URL); this only carries the request there and the answer back, whatever
 * its form — `application/json` {strokes} to be drawn with the pen, or an image.
 */
export interface Beautifier {
  /** Null when no model is attached or it did not answer in time. */
  beautify(request: BeautifyRequest): Promise<Response | null>;
}

const BEAUTIFY_TIMEOUT_MS = 20_000;
const PASSED_THROUGH = ["content-type", "content-length"] as const;

class RemoteBeautifier implements Beautifier {
  readonly #endpoint: AuthenticatedEndpoint;
  readonly #fetch: FetchLike;

  constructor(endpoint: AuthenticatedEndpoint, fetchFn: FetchLike) {
    this.#endpoint = endpoint;
    this.#fetch = fetchFn;
  }

  async beautify(request: BeautifyRequest): Promise<Response | null> {
    try {
      const answer = await this.#fetch(this.#endpoint.url, {
        method: "POST",
        headers: endpointHeaders(this.#endpoint, { "content-type": "application/json" }),
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(BEAUTIFY_TIMEOUT_MS),
      });
      if (!answer.ok) return null;
      const headers = new Headers();
      for (const name of PASSED_THROUGH) {
        const value = answer.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      return new Response(answer.body, { headers });
    } catch {
      return null;
    }
  }
}

const NO_BEAUTIFIER: Beautifier = { beautify: async () => null };

/** `onDemand` is set when the model is a sidecar that runs only while used: a request waits for it. */
export const createBeautifier = (
  endpoint: AuthenticatedEndpoint | null,
  fetchFn: FetchLike = fetch,
  onDemand: SidecarAccess | null = null,
): Beautifier => {
  if (endpoint === null) return NO_BEAUTIFIER;
  const remote = new RemoteBeautifier(endpoint, fetchFn);
  return onDemand === null
    ? remote
    : { beautify: (request) => onDemand.whenUp(() => remote.beautify(request)) };
};
