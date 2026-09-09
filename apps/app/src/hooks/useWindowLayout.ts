import { useEffect, useState } from "react";
import { useWindowDimensions } from "react-native";

import {
  type FoldFeatureSnapshot,
  getWindowLayoutState,
  type WindowLayoutState,
} from "@mobile/design/webDesignParity";
import { subscribeFoldingFeature } from "../../modules/folding-feature";

/**
 * Window size class + fold posture for dual-pane and early profile rail.
 * Width/height driven (works on web); Android FoldingFeature is an enhancement.
 */
export function useWindowLayout(): WindowLayoutState {
  const { width, height } = useWindowDimensions();
  const [fold, setFold] = useState<FoldFeatureSnapshot | null>(null);

  useEffect(() => {
    return subscribeFoldingFeature((snapshot) => {
      setFold(snapshot);
    });
  }, []);

  return getWindowLayoutState(width, height, fold);
}
