import { requireOptionalNativeModule } from "expo";

/**
 * Shape emitted by the Android FoldingFeature bridge.
 * Kept local so this module does not import the large design token file.
 * Structurally matches FoldFeatureSnapshot in webDesignParity.
 */
export type FoldFeatureSnapshot = {
  state: "FLAT" | "HALF_OPENED";
  orientation: "VERTICAL" | "HORIZONTAL";
  isSeparating: boolean;
  bounds: { x: number; y: number; width: number; height: number } | null;
};

export type FoldingFeatureModule = {
  getFoldingFeature(): Promise<FoldFeatureSnapshot | null>;
  addListener(
    eventName: "foldingFeatureChanged",
    listener: (event: FoldFeatureSnapshot | null) => void,
  ): { remove: () => void };
};

/**
 * Resolve the Android-only FoldingFeature bridge without crashing web / iOS /
 * Expo Go at module evaluation time.
 */
export function loadFoldingFeatureModule(): FoldingFeatureModule | null {
  return requireOptionalNativeModule<FoldingFeatureModule>("FoldingFeature");
}

/**
 * Subscribe to Jetpack WindowManager FoldingFeature updates.
 * No-ops on web / iOS / builds without the native module.
 */
export function subscribeFoldingFeature(
  callback: (snapshot: FoldFeatureSnapshot | null) => void,
): () => void {
  const nativeModule = loadFoldingFeatureModule();
  if (!nativeModule) {
    return () => {};
  }

  let active = true;
  void nativeModule
    .getFoldingFeature()
    .then((snapshot) => {
      if (active) {
        callback(normalizeSnapshot(snapshot));
      }
    })
    .catch(() => {
      // The first read is an enhancement. Without it the layout stays
      // width-only until the listener below reports a fold.
    });

  const subscription = nativeModule.addListener(
    "foldingFeatureChanged",
    (snapshot) => {
      callback(normalizeSnapshot(snapshot));
    },
  );

  return () => {
    active = false;
    subscription.remove();
  };
}

function normalizeSnapshot(
  snapshot: FoldFeatureSnapshot | null | Record<string, unknown>,
): FoldFeatureSnapshot | null {
  if (!snapshot || typeof snapshot !== "object") {
    return null;
  }
  const state = (snapshot as FoldFeatureSnapshot).state;
  if (state !== "FLAT" && state !== "HALF_OPENED") {
    return null;
  }
  return snapshot as FoldFeatureSnapshot;
}
