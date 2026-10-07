import { useFocusEffect } from "expo-router";
import { createHeroDotOffset } from "./heroBannerMotion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, ScrollView, View } from "react-native";
import {
  type BannerHomeDocument,
  type HomeHeroBanner,
  resolveHomeHeroBanners,
} from "@mobile/account/homeBannerResource";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { CarouselDots } from "@mobile/components/CarouselDots";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import { motion } from "@mobile/theme/motion";
import { webHomeHeroBanners } from "@mobile/design/webDesignParity";
import { HeroBannerImage } from "./HeroBannerImage";
import { HeroBannerLink } from "./HeroBannerLink";
import { HomeV2HeroCarousel } from "./HomeV2HeroCarousel";
import {
  buildLoopedHeroBannerSlides,
  getLoopedHeroBannerActiveIndex,
  getLoopedHeroBannerAutoAdvanceTarget,
  resolveLoopedHeroBannerJumpTarget,
} from "./homeHelpers";
import { useHomeScreenColors, useHomeScreenStyles } from "./homeScreenHooks";
import { type HomeLayoutMetrics } from "./homeTypes";

export function HomeHeroBanners({
  homeLayout,
  part = "all",
  primaryOnly = false,
}: {
  homeLayout: HomeLayoutMetrics;
  /** Local design mix: the main banner and the side row can sit in different places. */
  part?: "all" | "main" | "side";
  primaryOnly?: boolean;
}) {
  const styles = useHomeScreenStyles();
  const colors = useHomeScreenColors();
  const heroBannerResource = useCustomerAccountResource<
    readonly HomeHeroBanner[],
    BannerHomeDocument
  >({
    fixtureData: webHomeHeroBanners,
    resourceId: "homeBanner",
  });
  const heroBanners = resolveHomeHeroBanners(
    heroBannerResource.source,
    heroBannerResource.data,
    webHomeHeroBanners,
  );
  const mainBanners = part === "side"
    ? []
    : heroBanners.filter((banner) => banner.placement === "main");
  const sideBanners = primaryOnly || part === "main"
    ? []
    : heroBanners.filter((banner) => banner.placement === "side");
  const loopedMainBanners = useMemo(
    () => buildLoopedHeroBannerSlides(mainBanners),
    [mainBanners],
  );
  const heroCarouselSlides = loopedMainBanners.slides;
  const heroCarouselStartIndex = loopedMainBanners.startIndex;
  const [activeHeroBannerPage, setActiveHeroBannerPage] = useState(0);
  const [heroBannerWidth, setHeroBannerWidth] = useState(
    homeLayout.contentWidth,
  );
  const heroScrollX = useMemo(() => new Animated.Value(0), []);
  const heroDotScrollX = useMemo(
    () => createHeroDotOffset(heroScrollX, heroBannerWidth, mainBanners.length),
    [heroScrollX, heroBannerWidth, mainBanners.length],
  );
  const reducedMotion = useReducedMotion();
  const heroScrollRef = useRef<ScrollView>(null);
  const heroInteractingRef = useRef(false);
  const heroCarouselReadyRef = useRef(false);

  useEffect(() => {
    prefetchRemoteImages(heroBanners.map((banner) => banner.imageUri));
  }, [heroBanners]);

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
    heroCarouselReadyRef.current = true;
  }, [
    heroBannerWidth,
    heroCarouselStartIndex,
    heroScrollX,
    mainBanners.length,
  ]);

  // Retained Home must stop auto-scroll while another menu is in front.
  // Focus cleanup also prevents its timer competing with the next screen.
  useFocusEffect(
    useCallback(() => {
      // v2 (primaryOnly) runs its own carousel and autoplay below.
      if (
        primaryOnly ||
        reducedMotion ||
        mainBanners.length <= 1 ||
        heroBannerWidth <= 0
      ) {
        return;
      }
      const intervalId = setInterval(() => {
        if (heroInteractingRef.current || !heroCarouselReadyRef.current) {
          return;
        }
        setActiveHeroBannerPage((current) => {
          const { activeIndex, extendedIndex } =
            getLoopedHeroBannerAutoAdvanceTarget(current, mainBanners.length);
          heroScrollRef.current?.scrollTo({
            animated: true,
            x: extendedIndex * heroBannerWidth,
          });
          return activeIndex;
        });
      }, 5000);
      return () => clearInterval(intervalId);
    }, [heroBannerWidth, mainBanners.length, primaryOnly, reducedMotion]),
  );

  const handleHeroBannerMomentumEnd = (contentOffsetX: number) => {
    heroInteractingRef.current = false;

    if (mainBanners.length <= 1 || heroBannerWidth <= 0) {
      return;
    }

    const extendedIndex = Math.round(contentOffsetX / heroBannerWidth);
    const jumpTarget = resolveLoopedHeroBannerJumpTarget(
      extendedIndex,
      mainBanners.length,
    );

    if (jumpTarget !== null) {
      const jumpOffset = jumpTarget * heroBannerWidth;
      heroScrollRef.current?.scrollTo({ animated: false, x: jumpOffset });
      heroScrollX.setValue(jumpOffset);
      setActiveHeroBannerPage(
        getLoopedHeroBannerActiveIndex(jumpTarget, mainBanners.length),
      );
      return;
    }

    setActiveHeroBannerPage(
      getLoopedHeroBannerActiveIndex(extendedIndex, mainBanners.length),
    );
  };

  // #1122 — backend empty / failed / still loading must not reserve a 16:9 dark
  // hole above BrowseShortcuts. Fixtures never leak on the backend path
  // (`resolveHomeHeroBanners`); when there is nothing to show, render nothing.
  if (mainBanners.length === 0 && sideBanners.length === 0) {
    return null;
  }

  if (primaryOnly) {
    return (
      <HomeV2HeroCarousel
        aspectRatio={homeLayout.mainBannerAspectRatio}
        banners={mainBanners}
      />
    );
  }

  return (
    <View
      style={[
        styles.heroStack,
        homeLayout.isDesktop ? styles.heroStackDesktop : null,
      ]}
    >
      <View
        style={[
          styles.heroBannerSection,
          homeLayout.isDesktop ? styles.heroBannerSectionDesktop : null,
        ]}
      >
        {mainBanners.length > 0 ? (
          <View
            onLayout={(event) =>
              setHeroBannerWidth(event.nativeEvent.layout.width)
            }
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
                  style={[
                    styles.heroBannerLink,
                    styles.heroSlide,
                    { width: heroBannerWidth },
                  ]}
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
            style={[
              styles.sideHeroRow,
              homeLayout.isDesktop ? styles.sideHeroRowDesktop : null,
            ]}
            testID="home-hero-side-row"
          >
            {sideBanners.map((banner) => (
              <HeroBannerLink
                banner={banner}
                key={banner.id}
                style={[
                  styles.sideHeroFrame,
                  styles.heroBannerLink,
                  homeLayout.isDesktop
                    ? styles.sideHeroFrameDesktop
                    : styles.sideHeroFrameMobile,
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
