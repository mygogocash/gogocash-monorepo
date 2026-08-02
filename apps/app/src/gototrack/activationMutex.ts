// Phase B typecheck — the mutex used to hard-code a single result shape
// (`{ deeplink: string }`), which forced callers with richer discriminated
// unions (see GoGoTrackPromptActivationResult in promptCoordinator.ts) to
// lie about their return type. Made the mutex generic in the result shape
// so each caller keeps its own type-safety contract; the mutex only cares
// about serializing concurrent calls under the same key.
export type GoGoTrackActivationResult = {
  deeplink: string;
};

export function resolveGoGoTrackActivationKey(input: {
  detectionEventId?: string;
  merchantId: string;
  offerId: number;
  networkMerchantId: number;
}): string {
  if (input.detectionEventId) {
    return `detection:${input.detectionEventId}`;
  }

  return `merchant:${input.merchantId}:${input.offerId}:${input.networkMerchantId}`;
}

let inFlightKey: string | null = null;
// The in-flight promise is intentionally typed as unknown — a second caller
// racing the same key gets the SAME promise back, and its own local generic
// is what re-asserts the caller-side shape. Two concurrent callers of the
// same key with different declared result types would already be a bug at
// the call site, not something the mutex can prevent.
let inFlightPromise: Promise<unknown> | null = null;

export async function runExclusiveGoGoTrackActivation<T>(
  key: string,
  activate: () => Promise<T | null>,
): Promise<T | null> {
  if (inFlightPromise && inFlightKey === key) {
    return inFlightPromise as Promise<T | null>;
  }

  const promise = activate().finally(() => {
    if (inFlightKey === key && inFlightPromise === promise) {
      inFlightKey = null;
      inFlightPromise = null;
    }
  });

  inFlightKey = key;
  inFlightPromise = promise;
  return promise;
}

export function resetGoGoTrackActivationMutexForTests(): void {
  inFlightKey = null;
  inFlightPromise = null;
}
