import { useEffect, useMemo, useState } from "react";
import { PixelRatio, Platform, useWindowDimensions } from "react-native";

import {
  type FoldFeatureSnapshot,
  foldSnapshotInDp,
  getWindowLayoutState,
  type WindowLayoutState,
} from "@mobile/design/webDesignParity";

/**
 * Window size class + fold posture for dual-pane and early profile rail.
 * Width/height driven (works on web); Android FoldingFeature is an enhancement.
 *
 * The native bridge is lazy-required on Android only so web / iOS / happy-dom
 * render tests never evaluate `modules/folding-feature` (which imports `expo`).
 */
export function useWindowLayout(): WindowLayoutState {
  const { width, height } = useWindowDimensions();
  const [fold, setFold] = useState<FoldFeatureSnapshot | null>(null);

  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const foldingFeature = require("../../modules/folding-feature") as {
      subscribeFoldingFeature: (
        callback: (snapshot: FoldFeatureSnapshot | null) => void,
      ) => () => void;
    };

    return foldingFeature.subscribeFoldingFeature(setFold);
  }, []);

  // The native module sends window pixels; layout math runs in dp.
  const foldInDp = useMemo(
    () => foldSnapshotInDp(fold, PixelRatio.get()),
    [fold],
  );

  return getWindowLayoutState(width, height, foldInDp);
}
