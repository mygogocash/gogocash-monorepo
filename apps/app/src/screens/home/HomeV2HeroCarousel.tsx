import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
} from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  type BannerHomeDocument,
  type HomeHeroBanner,
  resolveHomeHeroBanners,
} from "@mobile/account/homeBannerResource";
import { CarouselDots } from "@mobile/components/CarouselDots";
import { webHomeHeroBanners } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { v2Shape, v2Space } from "@mobile/theme/v2Tokens";

import { DetectedRegionBanner } from "./DetectedRegionBanner";
import { HOME_V2_HEADER_TUCK } from "./HomeV2Header";
import { HeroBannerImage } from "./HeroBannerImage";
import { HeroBannerLink } from "./HeroBannerLink";

/** Gap between slides; with a 48dp inset the next slide peeks 24dp. */
const SLIDE_GAP = v2Space.xs;
const SLIDE_PEEK_INSET = 48;
/** After a touch, autoplay waits this long before it moves a slide again. */
const RESUME_AFTER_TOUCH_MS = 3000;
/** Web has no reliable drag/momentum-end events: settle after scrolling stops. */
const WEB_SCROLL_END_MS = 140;
/** Scroll events inside this window after an autoplay step are not a touch. */
const AUTOPLAY_SCROLL_MS = 800;
const isWeb = Platform.OS === "web";
const DOT_SIZE = 6;
const DOT_ACTIVE_WIDTH = 16;
const NO_BANNERS: readonly HomeHeroBanner[] = [];

/**
 * The CMS main banners for the v2 ads carousel, from the same resource and
 * resolver the legacy hero uses (backend: admin banners only, never fixtures;
 * fixtures mode: the bundled set). `loading` is true only while the first
 * backend answer is outstanding, so Home can hold the slot instead of flashing
 * the fallback band. Disabled (legacy, desktop, module off): nothing.
 */
export function useHomeV2PromoBanners(enabled: boolean): {
  readonly banners: readonly HomeHeroBanner[];
  readonly loading: boolean;
} {
  const resource = useCustomerAccountResource<
    readonly HomeHeroBanner[],
    BannerHomeDocument
  >({
    enabled,
    fixtureData: webHomeHeroBanners,
    resourceId: "homeBanner",
  });
  const banners = useMemo(
    () =>
      enabled
        ? resolveHomeHeroBanners(
            resource.source,
            resource.data,
            webHomeHeroBanners,
          ).filter((banner) => banner.placement === "main")
        : NO_BANNERS,
    [enabled, resource.data, resource.source],
  );
  useEffect(() => {
    prefetchRemoteImages(banners.map((banner) => banner.imageUri));
  }, [banners]);
  return {
    banners,
    loading: enabled && banners.length === 0 && resource.status === "loading",
  };
}

/*
 * v2 CMS promo carousel (Gojek's big promo card): rounded slides with the next
 * one peeking, a pill pager that stretches with the scroll offset on the
 * native driver, and a slow autoplay that stops while Home is not focused,
 * while the member is dragging, and entirely under Reduce Motion. Nothing is
 * rendered when the CMS returns no banners — never stock art.
 */
export function HomeV2HeroCarousel({
  aspectRatio,
  banners,
}: {
  aspectRatio: number;
  banners: readonly HomeHeroBanner[];
}) {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const [frameWidth, setFrameWidth] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const activeRef = useRef(0);
  const draggingRef = useRef(false);
  const pausedUntilRef = useRef(0);
  const autoplayScrollUntilRef = useRef(0);
  const webScrollEndRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollX = useMemo(() => new Animated.Value(0), []);
  const count = banners.length;
  const single = count === 1;
  const slideWidth = Math.max(
    0,
    frameWidth - (single ? v2Space.gutter * 2 : SLIDE_PEEK_INSET),
  );
  const pitch = slideWidth + SLIDE_GAP;

  const settle = (offsetX: number) => {
    if (pitch <= 0) return;
    const index = Math.min(count - 1, Math.max(0, Math.round(offsetX / pitch)));
    activeRef.current = index;
    setActiveIndex(index);
  };

  useEffect(
    () => () => {
      if (webScrollEndRef.current) clearTimeout(webScrollEndRef.current);
    },
    [],
  );

  /*
   * react-native-web ignores snapToInterval and does not reliably fire the
   * drag / momentum-end events, so on web a swipe never paused autoplay and the
   * next tick jumped from a stale slide. Any user scroll pauses autoplay; the
   * index settles once scrolling stops. CSS scroll-snap (styles below) snaps.
   */
  const handleWebScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetX = event.nativeEvent.contentOffset.x;
    if (Date.now() > autoplayScrollUntilRef.current) {
      pausedUntilRef.current = Date.now() + RESUME_AFTER_TOUCH_MS;
    }
    if (webScrollEndRef.current) clearTimeout(webScrollEndRef.current);
    webScrollEndRef.current = setTimeout(() => settle(offsetX), WEB_SCROLL_END_MS);
  };

  // Retained Home keeps this mounted behind other menus: the focus cleanup is
  // what stops the timer competing with the screen in front.
  useFocusEffect(
    useCallback(() => {
      if (reducedMotion || count <= 1 || pitch <= 0) return;
      const timer = setInterval(() => {
        if (draggingRef.current || Date.now() < pausedUntilRef.current) return;
        const next = (activeRef.current + 1) % count;
        activeRef.current = next;
        setActiveIndex(next);
        autoplayScrollUntilRef.current = Date.now() + AUTOPLAY_SCROLL_MS;
        scrollRef.current?.scrollTo({ animated: true, x: next * pitch });
      }, motion.duration.heroAutoplayDelayV2);
      return () => clearInterval(timer);
    }, [count, pitch, reducedMotion]),
  );

  if (count === 0) return null;

  return (
    <View
      onLayout={(event: LayoutChangeEvent) =>
        setFrameWidth(event.nativeEvent.layout.width)
      }
      style={styles.root}
      testID="home-v2-hero-carousel"
    >
      {frameWidth > 0 ? (
        <Animated.ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.track}
          decelerationRate="fast"
          disableIntervalMomentum
          horizontal
          onMomentumScrollEnd={(event) => {
            draggingRef.current = false;
            pausedUntilRef.current = Date.now() + RESUME_AFTER_TOUCH_MS;
            settle(event.nativeEvent.contentOffset.x);
          }}
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { x: scrollX } } }],
            {
              useNativeDriver: motion.useNativeDriver,
              listener: isWeb ? handleWebScroll : undefined,
            },
          )}
          onScrollBeginDrag={() => {
            draggingRef.current = true;
          }}
          onScrollEndDrag={(event) => {
            draggingRef.current = false;
            pausedUntilRef.current = Date.now() + RESUME_AFTER_TOUCH_MS;
            settle(event.nativeEvent.contentOffset.x);
          }}
          scrollEnabled={!single}
          scrollEventThrottle={16}
          showsHorizontalScrollIndicator={false}
          snapToAlignment="start"
          snapToInterval={single ? undefined : pitch}
          style={isWeb && !single ? webSnapTrack : undefined}
        >
          {banners.map((banner) => (
            <HeroBannerLink
              banner={banner}
              key={banner.id}
              style={[
                styles.slide,
                isWeb && !single ? webSnapSlide : null,
                {
                  aspectRatio,
                  backgroundColor: colors.fieldMuted,
                  width: slideWidth,
                },
              ]}
            >
              <HeroBannerImage banner={banner} style={styles.image} />
            </HeroBannerLink>
          ))}
        </Animated.ScrollView>
      ) : (
        // Reserve the slide's height before layout so the page does not jump.
        <View style={[styles.placeholder, { aspectRatio }]} />
      )}
      {count > 1 ? (
        <CarouselDots
          activeIndex={activeIndex}
          activeScale={DOT_ACTIVE_WIDTH / DOT_SIZE}
          color={colors.primaryDark}
          containerStyle={styles.dots}
          count={count}
          gap={DOT_SIZE}
          pageWidth={pitch}
          scrollX={scrollX}
          size={DOT_SIZE}
        />
      ) : null}
    </View>
  );
}

/*
 * Held slot while the first CMS answer loads: the slide's shape on a muted
 * surface, static (no loop, so nothing for Reduce Motion to stop), announced
 * as loading. Never stock art.
 */
export function HomeV2PromoPlaceholder({ aspectRatio }: { aspectRatio: number }) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={tc("Loading…")}
      accessibilityRole="progressbar"
      style={[
        styles.loadingSlide,
        { aspectRatio, backgroundColor: colors.fieldMuted },
      ]}
      testID="home-v2-hero-carousel-loading"
    />
  );
}

/*
 * Top of v2 Home when the CMS has banners (Gojek's promo card directly under
 * the pinned search header): the region notice first — below the header's
 * tuck, never covered — then the full-width ads carousel. The section keeps
 * the page gutter for the notice and lets the carousel run edge to edge (its
 * track owns the gutter and the peek). The notice renders nothing once the
 * region is confirmed, and then adds no gap either.
 */
export function HomeV2AdsBanner({
  aspectRatio,
  banners,
  loading,
  onRegionChange,
}: {
  aspectRatio: number;
  banners: readonly HomeHeroBanner[];
  loading: boolean;
  onRegionChange: () => void;
}) {
  return (
    <View style={styles.ads} testID="home-v2-ads">
      <DetectedRegionBanner onChangePress={onRegionChange} surface="neutral" />
      <View style={styles.adsBleed}>
        {banners.length > 0 ? (
          <HomeV2HeroCarousel aspectRatio={aspectRatio} banners={banners} />
        ) : loading ? (
          <HomeV2PromoPlaceholder aspectRatio={aspectRatio} />
        ) : null}
      </View>
    </View>
  );
}

/*
 * Web-only CSS snapping. scroll-padding offsets the snap line by the page
 * gutter so each slide lands where native's snapToInterval would put it.
 */
const webSnapTrack = {
  scrollSnapType: "x mandatory",
  scrollPaddingLeft: v2Space.gutter,
} as unknown as object;
const webSnapSlide = { scrollSnapAlign: "start" } as unknown as object;

const styles = StyleSheet.create({
  root: {
    width: "100%",
  },
  track: {
    gap: SLIDE_GAP,
    paddingHorizontal: v2Space.gutter,
  },
  slide: {
    borderRadius: v2Shape.card,
    overflow: "hidden",
  },
  image: {
    height: "100%",
    width: "100%",
  },
  placeholder: {
    marginHorizontal: v2Space.gutter,
  },
  dots: {
    marginTop: v2Space.sm,
  },
  loadingSlide: {
    borderRadius: v2Shape.card,
    marginHorizontal: v2Space.gutter,
  },
  ads: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingTop: HOME_V2_HEADER_TUCK + v2Space.sm,
  },
  adsBleed: {
    marginHorizontal: -v2Space.gutter,
  },
});
