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

import {
  legacyOnboardingCards,
  welcomeCards,
} from "@mobile/onboarding/onboardingCards";
import { OnboardingStoryProgress } from "@mobile/onboarding/v2/OnboardingStoryProgress";
import {
  OnboardingV2Screen,
  type OnboardingWelcomeActions,
} from "@mobile/onboarding/v2/OnboardingV2Screen";
import { buildWelcomeModel } from "@mobile/onboarding/v2/welcomeModel";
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
function onPhone(width = 390, fontScale = 1) {
  vi.spyOn(Dimensions, "get").mockReturnValue({
    fontScale,
    height: 844,
    scale: 1,
    width,
  });
}

/** Today's story cards (the real Thai ones; the harness stubs their WebP). */
const TH_STORY = legacyOnboardingCards("TH");
/** Welcome 2.0's slides for Thailand with GoGoLink live. */
const TH_WELCOME = welcomeCards(buildWelcomeModel({ market: "TH", golinkEnabled: true }));

function welcomeActions() {
  return {
    onGetStarted: vi.fn<() => void>(),
    onHaveAccount: vi.fn<() => void>(),
    onOpenLanguage: vi.fn<() => void>(),
  } satisfies OnboardingWelcomeActions;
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

/** The props React holds for a host node's nearest component that defines `prop`. */
type FiberNode = {
  alternate?: FiberNode | null;
  memoizedProps?: Record<string, unknown>;
  return?: FiberNode | null;
};
function hostProp<T>(element: HTMLElement, prop: string): T {
  const keys = Object.keys(element);
  const fiberKey = keys.find((key) => key.startsWith("__reactFiber$"));
  const propsKey = keys.find((key) => key.startsWith("__reactProps$"));
  const node = element as unknown as Record<string, unknown>;
  let fiber = fiberKey ? (node[fiberKey] as FiberNode) : null;
  // The node keeps the fiber it was created with, which may be the stale
  // alternate; the committed one holds the node's current props.
  if (fiber && propsKey && fiber.memoizedProps !== node[propsKey]) {
    fiber = fiber.alternate ?? fiber;
  }
  while (fiber) {
    const value = fiber.memoizedProps?.[prop];
    if (value !== undefined) return value as T;
    fiber = fiber.return ?? null;
  }
  throw new Error(`no ${prop} above ${element.getAttribute("data-testid")}`);
}

/**
 * A screen reader's swipe up (increment) or down (decrement) on the adjustable
 * pager. react-native-web drops accessibility actions from the DOM, so the
 * handler the screen registers is called as the native side would call it.
 */
function adjust(element: HTMLElement, actionName: "increment" | "decrement") {
  const handler = hostProp<(event: { nativeEvent: { actionName: string } }) => void>(
    element,
    "onAccessibilityAction",
  );
  act(() => {
    handler({ nativeEvent: { actionName } });
  });
}

function fillScale(dots: HTMLElement, segment: number): string {
  const fill = dots.children[segment]?.firstElementChild as HTMLElement | null;
  return fill?.style.transform ?? "";
}

describe("OnboardingV2Screen", () => {
  it("given a first launch > then all three story slides are mounted, in order", () => {
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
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
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    const cta = screen.getByTestId("onboarding-cta");
    expect(cta.textContent).toContain("Next");
    expect(cta.getAttribute("aria-label")).toBe("Next");
  });

  it("given the CTA three times > then it walks Next, Next, Start earning and finishes once", () => {
    const onFinish = vi.fn();
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={onFinish} />);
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
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={onFinish} />);
    const skip = screen.getByTestId("onboarding-skip");
    expect(skip.getAttribute("aria-label")).toBe("Skip");
    fireEvent.click(skip);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given the story bars > then there is one per slide and they announce where the member is", () => {
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    const dots = screen.getByTestId("onboarding-dots");
    expect(dots.children).toHaveLength(3);
    expect(dots.getAttribute("role")).toBe("progressbar");
    expect(dots.getAttribute("aria-valuenow")).toBe("1");
    expect(dots.getAttribute("aria-valuemin")).toBe("1");
    expect(dots.getAttribute("aria-valuemax")).toBe("3");
    expect(dots.getAttribute("aria-label")).toBe("Cashback every time you shop");

    fireEvent.click(screen.getByTestId("onboarding-cta"));
    expect(dots.getAttribute("aria-valuenow")).toBe("2");
    expect(dots.getAttribute("aria-label")).toBe("Get paid your way");
  });

  it("given the story bars > then a screen reader hears the slide number, not a bare percentage", () => {
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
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
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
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
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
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
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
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
    (phone) => {
      const card = onboardingV2CardSize(phone);
      const hero = onboardingV2HeroBox(card.width);
      const brands = TH_STORY.find((entry) => entry.art === "cluster");
      const payouts = TH_STORY.find((entry) => entry.art === "stack");
      expect(brands?.logos.length).toBeGreaterThan(0);
      expect(payouts?.rails.length).toBeGreaterThan(0);

      const chips = onboardingV2ClusterLayout(brands?.logos ?? [], card);
      const rails = onboardingV2StackLayout(payouts?.rails.length ?? 0, card);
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
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    for (const [id, label] of [
      ["shopee", "Shopee"],
      ["ktc", "KTC"],
    ]) {
      const logo = screen.getByTestId(`onboarding-logo-${id}`);
      expect(logo.getAttribute("aria-label")).toBe(label);
      expect(logo.getAttribute("role")).toBe("img");
      // The card hides its fill and the art; a logo inside that subtree
      // would vanish for a screen reader.
      expect(logo.closest('[aria-hidden="true"]')).toBeNull();
    }
  });

  it("given the payouts slide > then its rails are the market's, as readable text with no wallet or messenger mark", () => {
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    const payouts = screen.getByTestId("onboarding-card-payouts");
    expect(screen.getByTestId("onboarding-rail-bank").textContent).toBe("Bank Account");
    expect(screen.getByTestId("onboarding-rail-promptpay").textContent).toBe("PromptPay");
    expect(screen.getByTestId("onboarding-rail-crypto").textContent).toBe("Crypto Wallet");
    expect(payouts.textContent).toContain(
      "Withdraw to a bank account, PromptPay or a crypto wallet.",
    );
    expect(payouts.textContent).not.toMatch(/LINE Pay|MetaMask|Telegram/);
    expect(payouts.querySelector('[data-testid^="onboarding-logo-"]')).toBeNull();
  });

  it("given the GoGoLink slide > then it shows the tracked result", () => {
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    const stage = screen.getByTestId("onboarding-golink-stage");
    expect(stage.textContent).toContain("Cashback tracked");
    expect(stage.textContent).toContain("https://shopee.co.th/");
  });

  it("given each slide > then its service art is decorative and hidden from assistive tech", () => {
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    for (const art of ["shop", "spend", "golink"]) {
      const node = screen.getByTestId(`service-art-${art}`);
      expect(node.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it("given large text on a 320pt phone > then each payout pill may grow past its box and the stack reflows", () => {
    // The rail beside the hero is narrow on a 320pt phone, so its label wraps
    // to two lines, which outgrow a fixed-height pill from about 115% text.
    onPhone(320, 1.3);
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    const card = onboardingV2CardSize(320);
    const boxes = onboardingV2StackLayout(3, card);
    const stack = screen.getByTestId("onboarding-rail-stack");
    for (const [index, rail] of ["bank", "promptpay", "crypto"].entries()) {
      const pill = screen.getByTestId(`onboarding-rail-${rail}`);
      expect(pill.parentElement).toBe(stack);
      // A floor, not a ceiling, and in the flow rather than pinned in place.
      expect(Number.parseFloat(pill.style.minHeight)).toBeCloseTo(boxes[index].height, 3);
      expect(pill.style.height).toBe("");
      expect(getComputedStyle(pill).position).not.toBe("absolute");
      expect(Number.parseFloat(pill.style.width)).toBeCloseTo(boxes[index].width, 3);
      expect(Number.parseFloat(pill.style.marginLeft)).toBeCloseTo(boxes[index].left, 3);
    }
    // At 100% text the stack starts where the fixed layout put the first rail.
    expect(getComputedStyle(stack).position).toBe("absolute");
    expect(Number.parseFloat(stack.style.top)).toBeCloseTo(boxes[0].top, 3);
  });

  it("given Reduce Motion > then the story still renders and the CTA still walks to the end", () => {
    motionPref.reduced = true;
    const onFinish = vi.fn();
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={onFinish} />);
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

/*
 * Welcome 2.0 (Welcome & Get started brief §4.1, §7): the same pager with two
 * exits pinned on every slide, a language chip where Skip was, and three
 * ways to move (swipe, the art's thirds, the story segments) with no timer.
 */
describe("OnboardingV2Screen > Welcome 2.0", () => {
  function slides(): HTMLElement {
    return screen.getByTestId("onboarding-slides");
  }

  it("given Thailand with GoGoLink live > then W1, W2 and W3 are mounted, in order", () => {
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    expect(
      screen
        .getAllByTestId(/^onboarding-card-/)
        .map((node) => node.getAttribute("data-testid")),
    ).toEqual([
      "onboarding-card-hook",
      "onboarding-card-how_it_works",
      "onboarding-card-golink",
    ]);
  });

  it("given any slide > then Get started and I already have an account are pinned, and there is no Next or Skip", () => {
    const actions = welcomeActions();
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={actions} />);
    expect(screen.queryByTestId("onboarding-cta")).toBeNull();
    expect(screen.queryByTestId("onboarding-skip")).toBeNull();
    for (const segment of [0, 1, 2]) {
      fireEvent.click(screen.getByTestId(`onboarding-segment-${segment}`));
      const getStarted = screen.getByTestId("onboarding-get-started");
      const haveAccount = screen.getByTestId("onboarding-have-account");
      expect(getStarted.getAttribute("aria-label")).toBe("Get started");
      expect(getStarted.textContent).toBe("Get started");
      expect(haveAccount.getAttribute("aria-label")).toBe("I already have an account");
      expect(haveAccount.getAttribute("role")).toBe("button");
    }
    expect(actions.onGetStarted).not.toHaveBeenCalled();
  });

  it("given Get started on the first slide > then it exits straight away (it is the skip)", () => {
    const actions = welcomeActions();
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={actions} />);
    fireEvent.click(screen.getByTestId("onboarding-get-started"));
    expect(actions.onGetStarted).toHaveBeenCalledTimes(1);
    expect(actions.onHaveAccount).not.toHaveBeenCalled();
  });

  it("given I already have an account > then it takes the sign-in exit", () => {
    const actions = welcomeActions();
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={actions} />);
    fireEvent.click(screen.getByTestId("onboarding-have-account"));
    expect(actions.onHaveAccount).toHaveBeenCalledTimes(1);
    expect(actions.onGetStarted).not.toHaveBeenCalled();
  });

  it("given the language chip > then it shows the current language and opens the language sheet", () => {
    const actions = welcomeActions();
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={actions} />);
    const chip = screen.getByTestId("onboarding-language");
    expect(chip.textContent).toBe("EN");
    // The spoken name contains the visible label (WCAG 2.5.3), so a voice
    // user who says "EN" reaches it.
    expect(chip.getAttribute("aria-label")).toBe("Language: EN");
    fireEvent.click(chip);
    expect(actions.onOpenLanguage).toHaveBeenCalledTimes(1);
  });

  it("given the pager > then it is one adjustable element that says which slide and what it says", () => {
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    expect(slides().getAttribute("role")).toBe("slider");
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 1 of 3, Cashback every time you shop",
    );
    expect(slides().getAttribute("aria-label")).toContain("Cashback every time you shop");
    expect(slides().getAttribute("aria-label")).toContain(
      "Shop the brands you already use. Part of every order comes back to you.",
    );
  });

  it("given a tap on the art's right third > then it moves on, and the left third moves back", () => {
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    fireEvent.click(screen.getByTestId("onboarding-tap-next-hook"));
    expect(slides().getAttribute("aria-valuetext")).toBe("Slide 2 of 3, How you earn");
    expect(slides().getAttribute("aria-label")).toContain("How you earn");
    fireEvent.click(screen.getByTestId("onboarding-tap-previous-how_it_works"));
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 1 of 3, Cashback every time you shop",
    );
  });

  it("given a screen reader's swipe up or down > then the value it reads back names the new slide", () => {
    // After an adjustable changes, VoiceOver and TalkBack speak only its
    // value. "Slide 2 of 3" alone would never say what the slide is.
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    adjust(slides(), "increment");
    expect(slides().getAttribute("aria-valuetext")).toBe("Slide 2 of 3, How you earn");
    expect(hostProp<{ text: string }>(slides(), "accessibilityValue").text).toBe(
      "Slide 2 of 3, How you earn",
    );
    adjust(slides(), "increment");
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 3 of 3, Paste a link. Earn cashback.",
    );
    adjust(slides(), "decrement");
    expect(slides().getAttribute("aria-valuetext")).toBe("Slide 2 of 3, How you earn");
    adjust(slides(), "decrement");
    expect(hostProp<{ text: string }>(slides(), "accessibilityValue").text).toBe(
      "Slide 1 of 3, Cashback every time you shop",
    );
  });

  it("given the ends of the story > then taps stop there: nothing wraps and the last slide never exits by itself", () => {
    const actions = welcomeActions();
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={actions} />);
    fireEvent.click(screen.getByTestId("onboarding-tap-previous-hook"));
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 1 of 3, Cashback every time you shop",
    );
    fireEvent.click(screen.getByTestId("onboarding-segment-2"));
    fireEvent.click(screen.getByTestId("onboarding-tap-next-golink"));
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 3 of 3, Paste a link. Earn cashback.",
    );
    expect(actions.onGetStarted).not.toHaveBeenCalled();
    expect(actions.onHaveAccount).not.toHaveBeenCalled();
  });

  it("given the tap zones > then they are hidden from assistive tech (the adjustable pager does that job)", () => {
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    const zone = screen.getByTestId("onboarding-tap-next-hook");
    expect(zone.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("given the story segments > then each is a button that jumps to its slide", () => {
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    const dots = screen.getByTestId("onboarding-dots");
    expect(dots.children).toHaveLength(3);
    const third = screen.getByTestId("onboarding-segment-2");
    expect(third.getAttribute("role")).toBe("button");
    expect(third.getAttribute("aria-label")).toBe("Slide 3 of 3");
    fireEvent.click(third);
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 3 of 3, Paste a link. Earn cashback.",
    );
    expect(slides().getAttribute("aria-label")).toContain("Paste a link. Earn cashback.");
  });

  it("given the story segments > then each is a real 44dp-tall target around the same 3dp bar", () => {
    // hitSlop cannot reach past a parent's bounds on iOS (Fabric), and the
    // row was 3dp tall: the box itself has to be 44dp.
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    const dots = screen.getByTestId("onboarding-dots");
    for (const segment of [0, 1, 2]) {
      const button = screen.getByTestId(`onboarding-segment-${segment}`);
      expect(getComputedStyle(button).height).toBe("44px");
      const track = button.firstElementChild as HTMLElement;
      expect(getComputedStyle(track).height).toBe("3px");
    }
    // The look is unchanged: the row gives back the extra 41dp, so the bar
    // and everything below it sit where they did.
    expect(getComputedStyle(dots).marginTop).toBe("-20.5px");
    expect(getComputedStyle(dots).marginBottom).toBe("-20.5px");
    // The targets reach past the bars both ways. Upward, the header row sits
    // above them so the language chip keeps its whole target; downward, the
    // bars' column sits above the pager, which is painted after it.
    expect(getComputedStyle(screen.getByTestId("onboarding-header")).zIndex).toBe("1");
    const column = screen.getByTestId("onboarding-header").parentElement as HTMLElement;
    expect(column.contains(dots)).toBe(true);
    expect(getComputedStyle(column).zIndex).toBe("1");
  });

  it("given W2 in Thailand > then it shows the three steps, the registry rails and why it is free", () => {
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    const w2 = screen.getByTestId("onboarding-card-how_it_works");
    expect(w2.textContent).toContain("How you earn");
    expect(screen.getByTestId("onboarding-step-0").textContent).toBe("Tap Shop Now on a brand.");
    expect(screen.getByTestId("onboarding-step-1").textContent).toBe(
      "Buy as usual in the store's app or site.",
    );
    expect(screen.getByTestId("onboarding-step-2").textContent).toContain(
      "We track your cashback, then confirm it.",
    );
    expect(screen.getByTestId("onboarding-rails-line").textContent).toBe(
      "Withdraw to a bank account, PromptPay or a crypto wallet.",
    );
    expect(screen.getByTestId("onboarding-free-note").textContent).toBe(
      "Why is it free? Stores pay us for sending shoppers, and we share it with you.",
    );
    // The step dots are Shop, GoGoTrack and Spend, and decorative.
    for (const tone of ["shop", "gototrack", "spend"]) {
      const dot = screen.getByTestId(`onboarding-step-dot-${tone}`);
      expect(dot.closest('[aria-hidden="true"]')).not.toBeNull();
    }
    // The journey art is decorative too.
    expect(screen.getByTestId("onboarding-journey-shop")).toBeTruthy();
    expect(screen.getByTestId("onboarding-journey-gototrack")).toBeTruthy();
    expect(w2.textContent).not.toMatch(/LINE Pay|minute|hour|day|bonus|reward/i);
  });

  it("given Vietnam > then W2 names a crypto wallet only, W1 borrows no Thai brands, and there is no Thai GoGoLink demo", () => {
    const cards = welcomeCards(buildWelcomeModel({ market: "VN", golinkEnabled: true }));
    render(<OnboardingV2Screen cards={cards} welcome={welcomeActions()} />);
    expect(screen.getByTestId("onboarding-rails-line").textContent).toBe(
      "Withdraw to a crypto wallet.",
    );
    expect(screen.queryAllByTestId(/^onboarding-logo-/)).toEqual([]);
    expect(screen.queryByTestId("onboarding-card-golink")).toBeNull();
    expect(screen.getByTestId("onboarding-dots").children).toHaveLength(2);
    expect(slides().getAttribute("aria-valuetext")).toBe(
      "Slide 1 of 2, Cashback every time you shop",
    );
  });

  it("given GoGoLink not live > then the story is two slides", () => {
    const cards = welcomeCards(buildWelcomeModel({ market: "TH", golinkEnabled: false }));
    render(<OnboardingV2Screen cards={cards} welcome={welcomeActions()} />);
    expect(screen.queryByTestId("onboarding-card-golink")).toBeNull();
    expect(screen.getByTestId("onboarding-dots").children).toHaveLength(2);
  });

  it("given the slides settle > then each one is reported once, the first on mount", () => {
    const onStepViewed = vi.fn();
    render(
      <OnboardingV2Screen cards={TH_WELCOME} onStepViewed={onStepViewed} welcome={welcomeActions()} />,
    );
    expect(onStepViewed.mock.calls).toEqual([[0]]);
    fireEvent.click(screen.getByTestId("onboarding-segment-2"));
    expect(onStepViewed.mock.calls).toEqual([[0], [2]]);
  });

  it("given Reduce Motion > then the Welcome renders fully drawn and moves jump instead of scrolling", () => {
    motionPref.reduced = true;
    onPhone();
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    fireEvent.click(screen.getByTestId("onboarding-tap-next-hook"));
    expect(pager.scrollTo).toHaveBeenLastCalledWith({ animated: false, x: 390 });
    // The W2 steps start drawn (opacity 1), not waiting on a timer.
    const step = screen.getByTestId("onboarding-step-0");
    expect(step.style.opacity).toBe("1");
  });

  it.each([320, 390, 430])(
    "given a %ipt phone > then every Welcome slide renders with both exits and the art on the column",
    (phone) => {
      onPhone(phone);
      render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
      const expected = onboardingV2CardSize(phone);
      for (const id of ["hook", "how_it_works", "golink"]) {
        const art = screen.getByTestId(`onboarding-art-${id}`);
        expect(art.style.width).toBe(`${expected.width}px`);
      }
      expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
      expect(screen.getByTestId("onboarding-have-account")).toBeTruthy();
    },
  );

  it("given 200% system text > then the art shrinks first and both exits stay", () => {
    onPhone(390, 2);
    render(<OnboardingV2Screen cards={TH_WELCOME} welcome={welcomeActions()} />);
    const art = screen.getByTestId("onboarding-art-hook");
    const full = onboardingV2CardSize(390);
    const large = onboardingV2CardSize(390, 2);
    expect(large.width).toBeLessThan(full.width);
    expect(art.style.width).toBe(`${large.width}px`);
    expect(screen.getByTestId("onboarding-get-started")).toBeTruthy();
    expect(screen.getByTestId("onboarding-have-account")).toBeTruthy();
  });

  it("given the story mode at 200% text > then today's card is unchanged", () => {
    onPhone(390, 2);
    render(<OnboardingV2Screen cards={TH_STORY} onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-art-brands").style.width).toBe(
      `${onboardingV2CardSize(390).width}px`,
    );
  });
});
