import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import {
  type BannerHomeDocument,
  type HomeHeroBanner,
  resolveHomeHeroBanners,
} from "@mobile/account/homeBannerResource";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { CarouselDots } from "@mobile/components/CarouselDots";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { motion } from "@mobile/theme/motion";
import { webHomeHeroBanners } from "@mobile/design/webDesignParity";
import { HeroBannerImage } from "./HeroBannerImage";
import { HeroBannerLink } from "./HeroBannerLink";
import {
  buildLoopedHeroBannerSlides,
  getLoopedHeroBannerActiveIndex,
  getLoopedHeroBannerAutoAdvanceTarget,
  getLoopedHeroBannerDotScrollX,
  resolveLoopedHeroBannerJumpTarget,
} from "./homeHelpers";
import { useHomeScreenColors, useHomeScreenStyles } from "./homeScreenHooks";
import { type HomeLayoutMetrics } from "./homeTypes";

export function HomeHeroBanners({
  homeLayout,
  part = "all",
}: {
  homeLayout: HomeLayoutMetrics;
  /** Local design mix: the main banner and the side row can sit in different places. */
  part?: "all" | "main" | "side";
}) {
  const styles = useHomeScreenStyles();
  const colors = useHomeScreenColors();
  const heroBannerResource = useCustomerAccountResource<readonly HomeHeroBanner[], BannerHomeDocument>({
    fixtureData: webHomeHeroBanners,
    resourceId: "homeBanner",
  });
  // Memoized: the 5 s auto-advance re-renders this component, and fresh arrays
  // here re-ran the prefetch below (every banner image, every rotation) and
  // rebuilt the looped slides each time.
  const heroBanners = useMemo(
    () => resolveHomeHeroBanners(heroBannerResource.source, heroBannerResource.data, webHomeHeroBanners),
    [heroBannerResource.source, heroBannerResource.data],
  );
  const mainBanners = useMemo(
    () => (part === "side" ? [] : heroBanners.filter((banner) => banner.placement === "main")),
    [heroBanners, part],
  );
  const sideBanners = useMemo(
    () => (part === "main" ? [] : heroBanners.filter((banner) => banner.placement === "side")),
    [heroBanners, part],
  );
  const screenFocused = useScreenFocused();
  const loopedMainBanners = useMemo(
    () => buildLoopedHeroBannerSlides(mainBanners),
    [mainBanners],
  );
  const heroCarouselSlides = loopedMainBanners.slides;
  const heroCarouselStartIndex = loopedMainBanners.startIndex;
  const [activeHeroBannerPage, setActiveHeroBannerPage] = useState(0);
  const [heroBannerWidth, setHeroBannerWidth] = useState(homeLayout.contentWidth);
  const heroScrollX = useMemo(() => new Animated.Value(0), []);
  const heroDotScrollX = useMemo(() => new Animated.Value(0), []);
  const reducedMotion = useReducedMotion();
  const heroScrollRef = useRef<ScrollView>(null);
  const heroInteractingRef = useRef(false);
  const heroCarouselReadyRef = useRef(false);

  const heroImageKey = heroBanners.map((banner) => banner.imageUri).join("\n");
  useEffect(() => {
    if (heroImageKey) prefetchRemoteImages(heroImageKey.split("\n"));
  }, [heroImageKey]);

  useEffect(() => {
    heroCarouselReadyRef.current = false;
    setActiveHeroBannerPage(0);
  }, [mainBanners.length]);

  useEffect(() => {
    if (mainBanners.length <= 1 || heroBannerWidth <= 0) {
      return;
    }

    const startOffset = heroCarouselStartIndex * heroBannerWidth;
    heroScrollRef.current?.scrollTo({ animated: false, x: startOffset });
    heroScrollX.setValue(startOffset);
    heroDotScrollX.setValue(0);
    heroCarouselReadyRef.current = true;
  }, [heroBannerWidth, heroCarouselStartIndex, heroDotScrollX, heroScrollX, mainBanners.length]);

  // Premium auto-advance: cycle the main hero banners on a gentle interval, but stay out of the way —
  // pause while the user is actively dragging, while Home is not the focused tab (tab screens stay
  // mounted), and disable entirely under reduce-motion.
  useEffect(() => {
    if (!screenFocused || reducedMotion || mainBanners.length <= 1 || heroBannerWidth <= 0) {
      return;
    }
    const intervalId = setInterval(() => {
      if (heroInteractingRef.current || !heroCarouselReadyRef.current) {
        return;
      }
      setActiveHeroBannerPage((current) => {
        const { activeIndex, extendedIndex } = getLoopedHeroBannerAutoAdvanceTarget(
          current,
          mainBanners.length,
        );
        heroScrollRef.current?.scrollTo({
          animated: true,
          x: extendedIndex * heroBannerWidth,
        });
        return activeIndex;
      });
    }, 5000);
    return () => clearInterval(intervalId);
  }, [heroBannerWidth, mainBanners.length, reducedMotion, screenFocused]);

  const syncHeroBannerScrollState = (contentOffsetX: number) => {
    if (mainBanners.length <= 1 || heroBannerWidth <= 0) {
      return;
    }

    heroDotScrollX.setValue(
      getLoopedHeroBannerDotScrollX(contentOffsetX, heroBannerWidth, mainBanners.length),
    );
  };

  const handleHeroBannerMomentumEnd = (contentOffsetX: number) => {
    heroInteractingRef.current = false;

    if (mainBanners.length <= 1 || heroBannerWidth <= 0) {
      return;
    }

    const extendedIndex = Math.round(contentOffsetX / heroBannerWidth);
    const jumpTarget = resolveLoopedHeroBannerJumpTarget(extendedIndex, mainBanners.length);

    if (jumpTarget !== null) {
      const jumpOffset = jumpTarget * heroBannerWidth;
      heroScrollRef.current?.scrollTo({ animated: false, x: jumpOffset });
      heroScrollX.setValue(jumpOffset);
      heroDotScrollX.setValue(
        getLoopedHeroBannerDotScrollX(jumpOffset, heroBannerWidth, mainBanners.length),
      );
      setActiveHeroBannerPage(getLoopedHeroBannerActiveIndex(jumpTarget, mainBanners.length));
      return;
    }

    syncHeroBannerScrollState(contentOffsetX);
  };

  // #1122 — backend empty / failed / still loading must not reserve a 16:9 dark
  // hole above BrowseShortcuts. Fixtures never leak on the backend path
  // (`resolveHomeHeroBanners`); when there is nothing to show, render nothing.
  if (mainBanners.length === 0 && sideBanners.length === 0) {
    return null;
  }

  return (
    <View style={[styles.heroStack, homeLayout.isDesktop ? styles.heroStackDesktop : null]}>
      <View
        style={[
          styles.heroBannerSection,
          homeLayout.isDesktop ? styles.heroBannerSectionDesktop : null,
        ]}
      >
      {mainBanners.length > 0 ? (
        <View
          onLayout={(event) => setHeroBannerWidth(event.nativeEvent.layout.width)}
          style={[
            styles.mainHeroFrame,
            { aspectRatio: homeLayout.mainBannerAspectRatio },
            homeLayout.isDesktop ? styles.mainHeroFrameDesktop : null,
          ]}
          testID="home-hero-main-frame"
        >
          <Animated.ScrollView
            ref={heroScrollRef}
            contentContainerStyle={styles.heroScrollContent}
            decelerationRate="fast"
            disableIntervalMomentum
            horizontal
            onMomentumScrollEnd={(event) => {
              handleHeroBannerMomentumEnd(event.nativeEvent.contentOffset.x);
            }}
            onScrollBeginDrag={() => {
              heroInteractingRef.current = true;
            }}
            onScroll={Animated.event(
              [{ nativeEvent: { contentOffset: { x: heroScrollX } } }],
              {
                listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                  syncHeroBannerScrollState(event.nativeEvent.contentOffset.x);
                },
                useNativeDriver: motion.useNativeDriver,
              },
            )}
            pagingEnabled
            scrollEventThrottle={16}
            showsHorizontalScrollIndicator={false}
            snapToAlignment="start"
            snapToInterval={heroBannerWidth}
            style={styles.heroScroll}
          >
            {heroCarouselSlides.map((banner, index) => (
              <HeroBannerLink
                banner={banner}
                key={`${banner.id}-${index}`}
                style={[styles.heroBannerLink, styles.heroSlide, { width: heroBannerWidth }]}
              >
                <HeroBannerImage banner={banner} style={styles.heroImage} />
              </HeroBannerLink>
            ))}
          </Animated.ScrollView>
          <CarouselDots
            activeIndex={activeHeroBannerPage}
            color={colors.white}
            containerStyle={styles.heroDots}
            count={mainBanners.length}
            pageWidth={heroBannerWidth}
            scrollX={heroDotScrollX}
            size={8}
          />
        </View>
      ) : null}

      {sideBanners.length > 0 ? (
        <View
          style={[styles.sideHeroRow, homeLayout.isDesktop ? styles.sideHeroRowDesktop : null]}
          testID="home-hero-side-row"
        >
          {sideBanners.map((banner) => (
            <HeroBannerLink
              banner={banner}
              key={banner.id}
              style={[
                styles.sideHeroFrame,
                styles.heroBannerLink,
                homeLayout.isDesktop ? styles.sideHeroFrameDesktop : styles.sideHeroFrameMobile,
              ]}
            >
              <HeroBannerImage banner={banner} style={styles.heroImage} />
            </HeroBannerLink>
          ))}
        </View>
      ) : null}
      </View>
    </View>
  );
}
