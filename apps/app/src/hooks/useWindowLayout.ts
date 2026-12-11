import { useEffect, useMemo, useState } from "react";
import { PixelRatio, Platform, useWindowDimensions } from "react-native";

import {
  type FoldFeatureSnapshot,
  foldSnapshotInDp,
  getWindowLayoutState,
  type WindowLayoutState,
} from "@mobile/design/webDesignParity";

type FoldSubscriber = (
  callback: (snapshot: FoldFeatureSnapshot | null) => void,
) => () => void;

/**
 * The Android FoldingFeature bridge. It is lazy-required on Android only so
 * web / iOS / happy-dom render tests never evaluate `modules/folding-feature`
 * (which imports `expo`).
 */
function subscribeNativeFoldingFeature(
  callback: (snapshot: FoldFeatureSnapshot | null) => void,
): () => void {
  if (Platform.OS !== "android") {
    return () => undefined;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const foldingFeature = require("../../modules/folding-feature") as {
    subscribeFoldingFeature: FoldSubscriber;
  };

  return foldingFeature.subscribeFoldingFeature(callback);
}

/**
 * Window size class + fold posture for dual-pane and early profile rail.
 * Width/height driven (works on web); Android FoldingFeature is an enhancement.
 *
 * `subscribeFold` is where fold events come from: the Android bridge by
 * default. Tests pass their own source to send fold events after mount.
 */
export function useWindowLayout(
  subscribeFold: FoldSubscriber = subscribeNativeFoldingFeature,
): WindowLayoutState {
  const { width, height } = useWindowDimensions();
  const [fold, setFold] = useState<FoldFeatureSnapshot | null>(null);

  useEffect(() => subscribeFold(setFold), [subscribeFold]);

  // The native module sends window pixels; layout math runs in dp.
  const foldInDp = useMemo(
    () => foldSnapshotInDp(fold, PixelRatio.get()),
    [fold],
  );

  return getWindowLayoutState(width, height, foldInDp);
}
