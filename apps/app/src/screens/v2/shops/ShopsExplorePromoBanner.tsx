import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  Linking,
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  useWindowDimensions,
} from "react-native";
import { Image } from "expo-image";
import { useFocusEffect } from "expo-router";

import type { SpecificPageBannerTarget } from "@mobile/account/specificPageBannerResource";
import { trackBrandDetailNavigation } from "@mobile/analytics/brandDetailNavigation";
import { trackPromotionSelect } from "@mobile/analytics/events";
import { safeHttpsUrl } from "@mobile/api/safeHttpUrl";
import { CarouselDots } from "@mobile/components/CarouselDots";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import type { DirectoryPromo } from "@mobile/screens/discovery/discoveryTypes";
import { resolveOwnSiteBannerPath } from "@mobile/screens/v2/shops/shopsExploreV2Model";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space } from "@mobile/theme/v2Tokens";

/*
 * The page's CMS banner (useSpecificPageBanner) as a GoFood banner card
 * (SEEN dd634686): one 16dp-radius card per slide, full gutter width, height
 * from the CMS aspect ratio, and a pill pager. Autoplay follows Home's v2
 * carousel (heroAutoplayDelayV2): it stops while the page is not focused,
 * while the member drags, and entirely under Reduce Motion. Each slide keeps
 * its own CMS link; a slide without one is a picture, not a dead button.
 * Nothing renders when the CMS has no banner — never stock art.
 */

type PromoSlide = DirectoryPromo["slides"][number];

const SLIDE_GAP = v2Space.xs;
/** After a touch, autoplay waits this long before it moves again. */
const RESUME_AFTER_TOUCH_MS = 3000;
/** Web has no reliable drag/momentum-end events: settle once scrolling stops. */
const WEB_SCROLL_END_MS = 140;
/** Scroll events inside this window after an autoplay step are not a touch. */
const AUTOPLAY_SCROLL_MS = 800;
const DOT_SIZE = 6;
const DOT_ACTIVE_WIDTH = 16;
const isWeb = Platform.OS === "web";

function slideImageUri(slide: PromoSlide): string | null {
  const uri = typeof slide.imageUri === "string" ? slide.imageUri.trim() : "";
  return uri ? uri : null;
}

function PromoSlideAction({
  slide,
  slot,
  pageTarget,
  promotionName,
  width,
  aspectRatio,
  children,
}: {
  readonly slide: PromoSlide;
  readonly slot: number;
  readonly pageTarget: SpecificPageBannerTarget;
  readonly promotionName: string;
  readonly width: number;
  readonly aspectRatio: number;
  readonly children: ReactNode;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const openLink = useOpenCustomerV2Link();
  // The CMS label is English ("Shops promotion 1"); legacy translates it too.
  const label = tc(slide.accessibilityLabel);
  const frame = StyleSheet.flatten([
    styles.slide,
    { aspectRatio, backgroundColor: colors.fieldMuted, width },
  ]);
  const href = slide.href?.trim() ?? "";
  const testID = `shops-v2-banner-slide-${slide.id}`;
  // Analytics carry the slot and campaign id, never the destination URL.
  const track = () =>
    trackPromotionSelect(null, {
      creativeSlot: `${pageTarget}:${slot}`,
      promotionId: slide.id,
      promotionName,
    });

  if (!href) {
    return (
      <View style={frame} testID={testID}>
        {children}
      </View>
    );
  }

  // GoGoCash's own site (e.g. https://app.gogocash.co/en/shop/<id>) opens in place.
  const ownSitePath = resolveOwnSiteBannerPath(href);
  if (ownSitePath) {
    return (
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        onPress={() => {
          track();
          trackBrandDetailNavigation({ href: ownSitePath, sourceSection: "explore" });
          openLink(ownSitePath);
        }}
        pressScale={motion.scale.subtlePress}
        style={frame}
        testID={testID}
      >
        {children}
      </SpringPressable>
    );
  }

  if (/^https?:\/\//i.test(href)) {
    // A partner page opens over https; a URL carrying credentials opens nothing.
    const external = safeHttpsUrl(href);
    if (!external) {
      return (
        <View style={frame} testID={testID}>
          {children}
        </View>
      );
    }
    return (
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        onPress={() => {
          track();
          void Linking.openURL(external);
        }}
        pressScale={motion.scale.subtlePress}
        style={frame}
        testID={testID}
      >
        {children}
      </SpringPressable>
    );
  }

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="link"
      onPress={() => {
        track();
        trackBrandDetailNavigation({ href, sourceSection: "explore" });
        openLink(href);
      }}
      pressScale={motion.scale.subtlePress}
      style={frame}
      testID={testID}
    >
      {children}
    </SpringPressable>
  );
}

export function ShopsExplorePromoBanner({
  promo,
  pageTarget,
  testID = "shops-v2-banner",
}: {
  readonly promo: DirectoryPromo;
  readonly pageTarget: SpecificPageBannerTarget;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const { width: windowWidth } = useWindowDimensions();
  const slides = useMemo(
    () => promo.slides.filter((slide) => slideImageUri(slide) !== null),
    [promo.slides],
  );
  // The banner spans the phone width; start there so the first frame already
  // draws the card (onLayout then refines it on tablets and split views).
  const [frameWidth, setFrameWidth] = useState(windowWidth);
  const [activeIndex, setActiveIndex] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const activeRef = useRef(0);
  const draggingRef = useRef(false);
  const pausedUntilRef = useRef(0);
  const autoplayScrollUntilRef = useRef(0);
  const webScrollEndRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollX = useMemo(() => new Animated.Value(0), []);
  const count = slides.length;
  const slideWidth = Math.max(0, frameWidth - v2Space.gutter * 2);
  const pitch = slideWidth + SLIDE_GAP;
  const aspectRatio = promo.aspectRatio > 0 ? promo.aspectRatio : 16 / 9;

  useEffect(() => {
    prefetchRemoteImages(slides.map(slideImageUri));
  }, [slides]);

  useEffect(
    () => () => {
      if (webScrollEndRef.current) clearTimeout(webScrollEndRef.current);
    },
    [],
  );

  const settle = (offsetX: number) => {
    if (pitch <= 0) return;
    const index = Math.min(count - 1, Math.max(0, Math.round(offsetX / pitch)));
    activeRef.current = index;
    setActiveIndex(index);
  };

  // react-native-web ignores snapToInterval and drag/momentum-end events are
  // unreliable there: any user scroll pauses autoplay and the index settles
  // once scrolling stops (CSS scroll-snap does the snapping).
  const handleWebScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetX = event.nativeEvent.contentOffset.x;
    if (Date.now() > autoplayScrollUntilRef.current) {
      pausedUntilRef.current = Date.now() + RESUME_AFTER_TOUCH_MS;
    }
    if (webScrollEndRef.current) clearTimeout(webScrollEndRef.current);
    webScrollEndRef.current = setTimeout(() => settle(offsetX), WEB_SCROLL_END_MS);
  };

  // The focus cleanup stops the timer while another screen is in front.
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
  const single = count === 1;

  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        // A transient 0-width layout (hidden parent, first web pass) must not
        // collapse the carousel back to its placeholder.
        const width = event.nativeEvent.layout.width;
        if (width > 0) setFrameWidth(width);
      }}
      style={styles.root}
      testID={testID}
    >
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
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
          useNativeDriver: motion.useNativeDriver,
          listener: isWeb ? handleWebScroll : undefined,
        })}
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
        {slides.map((slide, index) => (
          <View key={slide.id} style={isWeb && !single ? webSnapSlide : undefined}>
            <PromoSlideAction
              aspectRatio={aspectRatio}
              pageTarget={pageTarget}
              promotionName={promo.title}
              slide={slide}
              slot={slide.slot ?? index + 1}
              width={slideWidth}
            >
              <Image
                accessibilityLabel={tc(slide.accessibilityLabel)}
                cachePolicy="memory-disk"
                contentFit="cover"
                recyclingKey={slideImageUri(slide) ?? slide.id}
                source={{ uri: slideImageUri(slide) ?? "" }}
                style={styles.image}
                transition={motion.duration.fast}
              />
            </PromoSlideAction>
          </View>
        ))}
      </Animated.ScrollView>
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
 * Web-only CSS snapping; scroll-padding offsets the snap line by the page
 * gutter so each card lands where native's snapToInterval would put it.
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
    width: "100%",
    height: "100%",
    // Radius on the image too: Android's new architecture does not reliably
    // clip a child image to the parent's rounded overflow.
    borderRadius: v2Shape.card,
  },
  dots: {
    marginTop: v2Space.sm,
  },
});
