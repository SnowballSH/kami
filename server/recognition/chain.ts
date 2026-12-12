/** Builds what /api/recognize asks: the sidecar over the k-NN when a sidecar is configured, else the k-NN alone. */
import type { AuthenticatedEndpoint, FetchLike } from "../http/endpoint";
import type { SidecarAccess } from "../sidecar/onDemand";
import { FallbackRecognizer } from "./fallbackRecognizer";
import { checkEyeHealth, describeEye } from "./health";
import { asSketchRanker } from "./inProcessRanker";
import { RemoteSketchRecognizer } from "./remoteRecognizer";
import type { InProcessSketchRanker, SketchRanker } from "./types";

export interface RecognizerChain {
  readonly recognizer: SketchRanker;
  describe(): Promise<string>;
}

export interface ChainSettings {
  readonly log: (line: string) => void;
  readonly fetchFn: FetchLike;
  /** Set when the sidecar runs only on demand: the k-NN answers alone whenever it is not up. */
  readonly onDemand: SidecarAccess | null;
}

const EYE_NOT_CONFIGURED = "eye: not configured (KAMI_RECOGNIZER_URL), using k-NN";
const EYE_WENT_QUIET = "eye: stopped answering, using k-NN";
const EYE_CAME_BACK = "eye: answering again";
const EYE_ON_DEMAND = "eye: starts with the first sketch (KAMI_SIDECAR=lazy), k-NN until it is up";

export const createRecognizerChain = (
  sidecar: AuthenticatedEndpoint | null,
  knn: InProcessSketchRanker,
  { log = console.log, fetchFn = fetch, onDemand = null }: Partial<ChainSettings> = {},
): RecognizerChain => {
  const floor = asSketchRanker(knn);
  if (sidecar === null) {
    return { recognizer: floor, describe: async () => EYE_NOT_CONFIGURED };
  }
  const eye = new FallbackRecognizer(new RemoteSketchRecognizer(sidecar, fetchFn), floor, {
    onPrimaryAvailabilityChange: (available) => log(available ? EYE_CAME_BACK : EYE_WENT_QUIET),
  });
  if (onDemand === null) {
    return {
      recognizer: eye,
      describe: async () => describeEye(await checkEyeHealth(sidecar, fetchFn)),
    };
  }
  return {
    recognizer: {
      read: async (strokes, options) =>
        (await onDemand.ifUp(() => eye.read(strokes, options))) ?? floor.read(strokes, options),
    },
    describe: async () => EYE_ON_DEMAND,
  };
};
