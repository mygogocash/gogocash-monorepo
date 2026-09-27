import { useEffect, type EffectCallback } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Dimensions } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The v2 (Gojek story-intro) onboarding. `onboarding-seen.test.ts` owns the
 * decision table and the copy catalogue, `onboarding-v2-model.test.ts` the
 * colours; this owns what a member can see and press, and that the new
 * surface keeps every testID the legacy screen's e2e locks rely on.
 */
const motionPref = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => motionPref.reduced,
}));

// The screen's sparkle loop is owned by focus: run the focus effect on mount.
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFocusEffect: (effect: EffectCallback) => useEffect(effect, []),
}));

/*
 * The pager seam. The harness's reanimated stub forwards only `onScroll`, and
 * a happy-dom ScrollView never measures content, so the test keeps the
 * handlers the screen registers (to drive CTA scrolls and drags frame by
 * frame) and wraps Animated.ScrollView to record its props and scrollTo calls.
 * Shared values persist across renders here, as they do on a device: the
 * stub's fresh box per render would forget the page a CTA scroll is heading
 * for. Styles still paint the value at render time (the first frame).
 */
type ScrollFrame = { contentOffset: { x: number; y: number } };
const pager = vi.hoisted(() => ({
  handlers: {} as {
    onBeginDrag?: () => void;
    onScroll?: (event: ScrollFrame) => void;
  },
  props: {} as { onContentSizeChange?: (width: number, height: number) => void },
  scrollTo: vi.fn(),
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const React = await import("react");
  const { ScrollView } = await import("react-native");
  const PagerScrollView = React.forwardRef(function PagerScrollView(
    props: Record<string, unknown>,
    ref: React.ForwardedRef<unknown>,
  ) {
    pager.props = props;
    React.useImperativeHandle(ref, () => ({ scrollTo: pager.scrollTo }));
    return <ScrollView {...props} />;
  });
  const stubHandler = actual.useAnimatedScrollHandler as (
    handlers: typeof pager.handlers,
  ) => unknown;
  return {
    ...actual,
    default: {
      ...(actual.default as Record<string, unknown>),
      ScrollView: PagerScrollView,
    },
    useAnimatedScrollHandler: (handlers: typeof pager.handlers) => {
      pager.handlers = handlers;
      return stubHandler(handlers);
    },
    useSharedValue: <T,>(initial: T) => React.useState(() => ({ value: initial }))[0],
  };
});

vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("expo-image", () => ({ Image: () => null }));

// Same seam as onboarding-screen.render.test.tsx: the asset requires cannot
// load in the render harness, so the cards come in mocked.
vi.mock("@mobile/onboarding/onboardingCards", async () => {
  const { ONBOARDING_CARD_COPY } =
    await import("@mobile/onboarding/onboardingCopy");
  return {
    ONBOARDING_CARDS: ONBOARDING_CARD_COPY.map((card) => ({
      ...card,
      art:
        card.id === "brands"
          ? "cluster"
          : card.id === "payouts"
            ? "stack"
            : "golink",
      logos:
        card.id === "golink"
          ? []
          : [
              {
                id: `${card.id}-one`,
                source: 1,
                label: "Example brand",
                x: 0,
                y: 0,
                scale: 1,
              },
            ],
    })),
  };
});

import type * as OnboardingCardsModule from "@mobile/onboarding/onboardingCards";
import { OnboardingStoryProgress } from "@mobile/onboarding/v2/OnboardingStoryProgress";
import { OnboardingV2Screen } from "@mobile/onboarding/v2/OnboardingV2Screen";
import {
  onboardingV2CardSize,
  onboardingV2ClusterLayout,
  onboardingV2HeroBox,
  onboardingV2StackLayout,
  overlapsOnboardingV2Hero,
} from "@mobile/onboarding/v2/onboardingV2Model";

beforeEach(() => {
  motionPref.reduced = false;
  pager.handlers = {};
  pager.props = {};
  pager.scrollTo.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * happy-dom measures nothing, so the window reads 0 wide and the pager would
 * ignore every scroll frame. Give it a phone's width before mounting.
 */
function onPhone(width = 390) {
  vi.spyOn(Dimensions, "get").mockReturnValue({
    fontScale: 1,
    height: 844,
    scale: 1,
    width,
  });
}

/** One scroll frame at `pages` page widths (fractions land between pages). */
function scrollFrame(pages: number, pageWidth: number) {
  act(() => {
    pager.handlers.onScroll?.({ contentOffset: { x: pages * pageWidth, y: 0 } });
  });
}

/** The page width the CTA scrolled by: its target offset on the first advance. */
function ctaPageWidth(): number {
  const call = pager.scrollTo.mock.lastCall?.[0] as { x: number } | undefined;
  expect(call).toBeDefined();
  return call?.x ?? 0;
}

function fillScale(dots: HTMLElement, segment: number): string {
  const fill = dots.children[segment]?.firstElementChild as HTMLElement | null;
  return fill?.style.transform ?? "";
}

describe("OnboardingV2Screen", () => {
  it("given a first launch > then all three story slides are mounted, in order", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-screen")).toBeTruthy();
    expect(screen.getByTestId("onboarding-pager")).toBeTruthy();
    expect(
      screen
        .getAllByTestId(/^onboarding-card-/)
        .map((node) => node.getAttribute("data-testid")),
    ).toEqual([
      "onboarding-card-brands",
      "onboarding-card-payouts",
      "onboarding-card-golink",
    ]);
  });

  it("given the first slide > then the CTA offers the next one, labelled as it reads", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    const cta = screen.getByTestId("onboarding-cta");
    expect(cta.textContent).toContain("Next");
    expect(cta.getAttribute("aria-label")).toBe("Next");
  });

  it("given the CTA three times > then it walks Next, Next, Start earning and finishes once", () => {
    const onFinish = vi.fn();
    render(<OnboardingV2Screen onFinish={onFinish} />);
    const cta = screen.getByTestId("onboarding-cta");
    fireEvent.click(cta); // -> payouts
    expect(onFinish).not.toHaveBeenCalled();
    expect(cta.textContent).toContain("Next");
    fireEvent.click(cta); // -> golink
    expect(cta.textContent).toContain("Start earning");
    expect(cta.getAttribute("aria-label")).toBe("Start earning");
    fireEvent.click(cta);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given Skip > then it finishes immediately, without walking the slides", () => {
    const onFinish = vi.fn();
    render(<OnboardingV2Screen onFinish={onFinish} />);
    const skip = screen.getByTestId("onboarding-skip");
    expect(skip.getAttribute("aria-label")).toBe("Skip");
    fireEvent.click(skip);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given the story bars > then there is one per slide and they announce where the member is", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    const dots = screen.getByTestId("onboarding-dots");
    expect(dots.children).toHaveLength(3);
    expect(dots.getAttribute("role")).toBe("progressbar");
    expect(dots.getAttribute("aria-valuenow")).toBe("1");
    expect(dots.getAttribute("aria-valuemin")).toBe("1");
    expect(dots.getAttribute("aria-valuemax")).toBe("3");
    expect(dots.getAttribute("aria-label")).toBe("Cashback at 220+ brands");

    fireEvent.click(screen.getByTestId("onboarding-cta"));
    expect(dots.getAttribute("aria-valuenow")).toBe("2");
    expect(dots.getAttribute("aria-label")).toBe("Get paid your way");
  });

  it("given the story bars > then a screen reader hears the slide number, not a bare percentage", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    const dots = screen.getByTestId("onboarding-dots");
    expect(dots.getAttribute("aria-valuetext")).toBe("Slide 1 of 3");
    fireEvent.click(screen.getByTestId("onboarding-cta"));
    expect(dots.getAttribute("aria-valuetext")).toBe("Slide 2 of 3");
  });

  it("given the first paint > then the current bar starts empty and fills, never full for a frame", () => {
    // The bars alone: nothing re-renders them after mount, so the DOM keeps
    // the first frame, painted from each shared value's initial value.
    render(
      <OnboardingStoryProgress count={3} index={0} label="Story" reducedMotion={false} />,
    );
    const dots = screen.getByTestId("onboarding-dots");
    expect(fillScale(dots, 0)).toBe("scaleX(0)");
    expect(fillScale(dots, 1)).toBe("scaleX(0)");
    expect(fillScale(dots, 2)).toBe("scaleX(0)");
  });

  it("given Reduce Motion > then the current bar is simply full, with no fill to play", () => {
    render(<OnboardingStoryProgress count={3} index={1} label="Story" reducedMotion />);
    const dots = screen.getByTestId("onboarding-dots");
    expect(fillScale(dots, 0)).toBe("scaleX(1)");
    expect(fillScale(dots, 1)).toBe("scaleX(1)");
    expect(fillScale(dots, 2)).toBe("scaleX(0)");
  });

  it("given the CTA's animated scroll > then the pages it passes never pull the story back", () => {
    onPhone();
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    const dots = screen.getByTestId("onboarding-dots");
    const cta = screen.getByTestId("onboarding-cta");
    fireEvent.click(cta);
    expect(pager.scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ animated: true }),
    );
    const width = ctaPageWidth();
    expect(width).toBe(390);
    expect(dots.getAttribute("aria-valuenow")).toBe("2");

    // The scroll leaves from page 0: its early frames still round to page 0.
    scrollFrame(0.1, width);
    scrollFrame(0.4, width);
    expect(dots.getAttribute("aria-valuenow")).toBe("2");
    expect(cta.textContent).toContain("Next");

    // It reaches its target; after that the member's own swipes count again.
    scrollFrame(0.6, width);
    scrollFrame(1, width);
    expect(dots.getAttribute("aria-valuenow")).toBe("2");
    scrollFrame(0, width);
    expect(dots.getAttribute("aria-valuenow")).toBe("1");
  });

  it("given a finger on the pager mid-scroll > then the swipe takes over from the CTA", () => {
    onPhone();
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    const dots = screen.getByTestId("onboarding-dots");
    fireEvent.click(screen.getByTestId("onboarding-cta"));
    const width = ctaPageWidth();

    act(() => {
      pager.handlers.onBeginDrag?.();
    });
    scrollFrame(0.2, width);
    expect(dots.getAttribute("aria-valuenow")).toBe("1");
  });

  it("given the pager re-lays out at a new width > then it re-anchors on the current card without animating", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    fireEvent.click(screen.getByTestId("onboarding-cta"));
    pager.scrollTo.mockClear();

    // Three pages of 500 each: the content now has the new page width.
    act(() => {
      pager.props.onContentSizeChange?.(1500, 800);
    });
    expect(pager.scrollTo).toHaveBeenCalledTimes(1);
    expect(pager.scrollTo).toHaveBeenCalledWith({ animated: false, x: 500 });
  });

  it.each([320, 390, 430])(
    "given a %ipt phone > then no brand chip or payout rail is drawn over the hero art",
    async (phone) => {
      // The real cards (the mock above stands in for rendering only); the
      // render harness stubs their bundled logos.
      const { ONBOARDING_CARDS: realCards } = await vi.importActual<
        typeof OnboardingCardsModule
      >("@mobile/onboarding/onboardingCards");
      const card = onboardingV2CardSize(phone);
      const hero = onboardingV2HeroBox(card.width);
      const brands = realCards.find((entry) => entry.art === "cluster");
      const payouts = realCards.find((entry) => entry.art === "stack");
      expect(brands?.logos.length).toBeGreaterThan(0);
      expect(payouts?.logos.length).toBeGreaterThan(0);

      const chips = onboardingV2ClusterLayout(brands?.logos ?? [], card);
      const rails = onboardingV2StackLayout(payouts?.logos.length ?? 0, card);
      for (const box of [...chips, ...rails]) {
        expect(overlapsOnboardingV2Hero(box, hero)).toBe(false);
        expect(box.left).toBeGreaterThanOrEqual(-0.001);
        expect(box.top).toBeGreaterThanOrEqual(-0.001);
        expect(box.left + box.width).toBeLessThanOrEqual(card.width + 0.001);
        expect(box.top + box.height).toBeLessThanOrEqual(card.height + 0.001);
      }

      // Chips may touch, but no brand mark hides behind another: the centres
      // of any two chips stay at least 90% of their radii apart.
      for (const [index, chip] of chips.entries()) {
        for (const other of chips.slice(index + 1)) {
          const distance = Math.hypot(
            chip.left + chip.width / 2 - (other.left + other.width / 2),
            chip.top + chip.height / 2 - (other.top + other.height / 2),
          );
          expect(distance).toBeGreaterThanOrEqual(0.9 * (chip.width + other.width) / 2);
        }
      }
    },
  );

  it("given every logo > then it is an announced image, outside the card's hidden decoration", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    for (const id of ["brands-one", "payouts-one"]) {
      const logo = screen.getByTestId(`onboarding-logo-${id}`);
      expect(logo.getAttribute("aria-label")).toBe("Example brand");
      expect(logo.getAttribute("role")).toBe("img");
      // The card hides its fill and the art; a logo inside that subtree
      // would vanish for a screen reader.
      expect(logo.closest('[aria-hidden="true"]')).toBeNull();
    }
  });

  it("given the GoGoLink slide > then it shows the tracked result", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    const stage = screen.getByTestId("onboarding-golink-stage");
    expect(stage.textContent).toContain("Cashback tracked");
    expect(stage.textContent).toContain("https://shopee.co.th/");
  });

  it("given each slide > then its service art is decorative and hidden from assistive tech", () => {
    render(<OnboardingV2Screen onFinish={vi.fn()} />);
    for (const art of ["shop", "spend", "golink"]) {
      const node = screen.getByTestId(`service-art-${art}`);
      expect(node.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it("given Reduce Motion > then the story still renders and the CTA still walks to the end", () => {
    motionPref.reduced = true;
    const onFinish = vi.fn();
    render(<OnboardingV2Screen onFinish={onFinish} />);
    const cta = screen.getByTestId("onboarding-cta");
    fireEvent.click(cta);
    // The CTA jumps instead of scrolling.
    expect(pager.scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ animated: false }),
    );
    fireEvent.click(cta);
    expect(cta.textContent).toContain("Start earning");
    expect(screen.getByTestId("onboarding-dots").getAttribute("aria-valuenow")).toBe(
      "3",
    );
    fireEvent.click(cta);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });
});
