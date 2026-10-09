import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, View, type LayoutChangeEvent } from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import {
  ACCORDION_SLIDE_PX,
  runAccordionMotion,
} from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";

import { DesktopGoLinkBanner } from "./DesktopGoLinkBanner";

type MobileTabletGoLinkBannerCollapseProps = {
  readonly isCovered: boolean;
  readonly onOpenGuideline: () => void;
  readonly onResultHref: (href: string) => void;
  /** Coming-soon state forwarded to the paste box so it renders disabled. */
  readonly comingSoon?: boolean;
  /** Local design mix: what the sheet covers instead of the paste box (the main banner). */
  readonly children?: ReactNode;
};

const BANNER_GAP = 12;

/**
 * Collapses the header GoLink paste box when the sheet chevron covers it.
 *
 * Height is the one owner (#1859). Cover keeps the node mounted and animates
 * measured height → 0, then unmounts only when height is 0 so Yoga never
 * reserves a blank band (#1122). `scaleY` is forbidden. Reduced motion snaps.
 * First paint stays open — no enter animation on load.
 */
export function MobileTabletGoLinkBannerCollapse({
  isCovered,
  onOpenGuideline,
  onResultHref,
  comingSoon = false,
  children,
}: MobileTabletGoLinkBannerCollapseProps) {
  const reducedMotion = useReducedMotion();
  const [bannerMounted, setBannerMounted] = useState(!isCovered);
  const [lockHeight, setLockHeight] = useState(false);

  const height = useMemo(() => new Animated.Value(0), []);
  const opacity = useMemo(() => new Animated.Value(isCovered ? 0 : 1), []);
  const translateY = useMemo(
    () => new Animated.Value(isCovered ? ACCORDION_SLIDE_PX : 0),
    [],
  );

  const measuredHeightRef = useRef(0);
  const isCoveredRef = useRef(isCovered);
  const bannerMountedRef = useRef(bannerMounted);
  const lockHeightRef = useRef(false);
  const prevCoveredRef = useRef(isCovered);
  const motionRef = useRef<Animated.CompositeAnimation | null>(null);

  isCoveredRef.current = isCovered;
  bannerMountedRef.current = bannerMounted;
  lockHeightRef.current = lockHeight;

  useLayoutEffect(() => {
    const stopMotion = () => {
      motionRef.current?.stop();
      motionRef.current = null;
      height.stopAnimation();
      opacity.stopAnimation();
      translateY.stopAnimation();
    };

    const snapClosed = () => {
      stopMotion();
      height.setValue(0);
      opacity.setValue(0);
      translateY.setValue(ACCORDION_SLIDE_PX);
      lockHeightRef.current = false;
      setLockHeight(false);
      setBannerMounted(false);
    };

    const snapOpen = () => {
      stopMotion();
      const measured = measuredHeightRef.current;
      if (measured > 0) {
        height.setValue(measured);
      }
      opacity.setValue(1);
      translateY.setValue(0);
      lockHeightRef.current = false;
      setLockHeight(false);
      setBannerMounted(true);
    };

    // First paint stays open. Only fly when the chevron actually flips cover.
    if (prevCoveredRef.current === isCovered) {
      return undefined;
    }
    prevCoveredRef.current = isCovered;

    if (reducedMotion) {
      if (isCovered) {
        snapClosed();
      } else {
        snapOpen();
      }
      return undefined;
    }

    if (isCovered) {
      const measured = measuredHeightRef.current;
      if (measured <= 0) {
        snapClosed();
        return undefined;
      }

      stopMotion();
      if (!lockHeightRef.current) {
        height.setValue(measured);
      }
      lockHeightRef.current = true;
      setBannerMounted(true);
      setLockHeight(true);

      const next = runAccordionMotion({
        duration: motion.duration.accordionExpand,
        height,
        measuredHeight: measured,
        opacity,
        open: false,
        translateY,
      });
      motionRef.current = next;
      next.start(({ finished }) => {
        if (!finished || !isCoveredRef.current) {
          return;
        }
        lockHeightRef.current = false;
        setLockHeight(false);
        setBannerMounted(false);
      });
      return () => stopMotion();
    }

    const measured = measuredHeightRef.current;
    if (measured <= 0) {
      snapOpen();
      return undefined;
    }

    stopMotion();
    if (!bannerMountedRef.current) {
      height.setValue(0);
      opacity.setValue(0);
      translateY.setValue(ACCORDION_SLIDE_PX);
    }
    setBannerMounted(true);
    lockHeightRef.current = true;
    setLockHeight(true);

    const next = runAccordionMotion({
      duration: motion.duration.accordionExpand,
      height,
      measuredHeight: measured,
      opacity,
      open: true,
      translateY,
    });
    motionRef.current = next;
    next.start(({ finished }) => {
      if (!finished || isCoveredRef.current) {
        return;
      }
      lockHeightRef.current = false;
      setLockHeight(false);
    });
    return () => stopMotion();
  }, [height, isCovered, opacity, reducedMotion, translateY]);

  const onMeasure = (event: LayoutChangeEvent) => {
    const nextHeight = Math.round(event.nativeEvent.layout.height);
    if (nextHeight > 0) {
      measuredHeightRef.current = nextHeight;
    }
  };

  if (!bannerMounted) {
    return null;
  }

  return (
    <Animated.View
      onLayout={(event) => {
        if (lockHeightRef.current) {
          return;
        }
        onMeasure(event);
      }}
      style={{
        height: lockHeight ? height : undefined,
        opacity,
        overflow: "hidden",
        pointerEvents: isCovered ? "none" : "auto",
        transform: [{ translateY }],
      }}
      testID="mobile-tablet-golink-collapse"
    >
      <View
        onLayout={onMeasure}
        style={{ paddingBottom: BANNER_GAP }}
        testID="mobile-tablet-golink-collapse-measure"
      >
        {children ?? (
          <DesktopGoLinkBanner
            comingSoon={comingSoon}
            onOpenGuideline={onOpenGuideline}
            onResultHref={onResultHref}
            variant="mobileTabletHeader"
          />
        )}
      </View>
    </Animated.View>
  );
}
