import { useEffect, useMemo, useState } from "react";
import { Animated, View } from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { runOpacityTiming } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";

import { DesktopGoLinkBanner } from "./DesktopGoLinkBanner";

type MobileTabletGoLinkBannerCollapseProps = {
  readonly isCovered: boolean;
  readonly onOpenGuideline: () => void;
  readonly onResultHref: (href: string) => void;
  /** Coming-soon state forwarded to the paste box so it renders disabled. */
  readonly comingSoon?: boolean;
};

/**
 * Collapses the header GoLink paste box when the sheet chevron covers it.
 *
 * #1122 — compositor scale-Y alone does **not** shrink Yoga layout height. An
 * interrupted exit animation used to leave the wrapper mounted at ~0 opacity
 * with the full paste-box height still reserved (large blank band above the
 * content sheet). Cover unmounts immediately so layout height is released;
 * expand still fades in.
 */
export function MobileTabletGoLinkBannerCollapse({
  isCovered,
  onOpenGuideline,
  onResultHref,
  comingSoon = false,
}: MobileTabletGoLinkBannerCollapseProps) {
  const reducedMotion = useReducedMotion();
  const [bannerMounted, setBannerMounted] = useState(!isCovered);
  const expandProgress = useMemo(() => new Animated.Value(isCovered ? 0 : 1), []);

  useEffect(() => {
    expandProgress.stopAnimation();

    if (isCovered) {
      // Unmount immediately — do not keep Yoga height for an exit animation.
      expandProgress.setValue(0);
      setBannerMounted(false);
      return undefined;
    }

    setBannerMounted(true);
    if (reducedMotion) {
      expandProgress.setValue(1);
      return undefined;
    }

    expandProgress.setValue(0);
    runOpacityTiming(expandProgress, {
      duration: motion.duration.accordionExpand,
      easing: motion.easing.out,
      toValue: 1,
    }).start();

    return () => expandProgress.stopAnimation();
  }, [expandProgress, isCovered, reducedMotion]);

  if (!bannerMounted) {
    return null;
  }

  return (
    <Animated.View
      style={{
        marginBottom: 12,
        opacity: expandProgress,
        overflow: "hidden",
        pointerEvents: "auto",
      }}
      testID="mobile-tablet-golink-collapse"
    >
      <View>
        <DesktopGoLinkBanner
          comingSoon={comingSoon}
          onOpenGuideline={onOpenGuideline}
          onResultHref={onResultHref}
          variant="mobileTabletHeader"
        />
      </View>
    </Animated.View>
  );
}
