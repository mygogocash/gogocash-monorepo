function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const sampleValues = Array.from({ length: 11 }, (_, index) =>
    calcBezier(index * 0.1, x1, x2),
  );

  function a(a1: number, a2: number) {
    return 1 - 3 * a2 + 3 * a1;
  }

  function b(a1: number, a2: number) {
    return 3 * a2 - 6 * a1;
  }

  function c(a1: number) {
    return 3 * a1;
  }

  function calcBezier(t: number, a1: number, a2: number) {
    return ((a(a1, a2) * t + b(a1, a2)) * t + c(a1)) * t;
  }

  function getSlope(t: number, a1: number, a2: number) {
    return 3 * a(a1, a2) * t * t + 2 * b(a1, a2) * t + c(a1);
  }

  function getTForX(x: number) {
    let intervalStart = 0;
    let currentSample = 1;
    const lastSample = sampleValues.length - 1;

    for (
      ;
      currentSample !== lastSample && sampleValues[currentSample] <= x;
      currentSample += 1
    ) {
      intervalStart += 0.1;
    }

    currentSample -= 1;

    const distance =
      (x - sampleValues[currentSample]) /
      (sampleValues[currentSample + 1] - sampleValues[currentSample]);
    let guessForT = intervalStart + distance * 0.1;

    for (let index = 0; index < 4; index += 1) {
      const currentSlope = getSlope(guessForT, x1, x2);

      if (currentSlope === 0) {
        return guessForT;
      }

      const currentX = calcBezier(guessForT, x1, x2) - x;
      guessForT -= currentX / currentSlope;
    }

    return guessForT;
  }

  return (x: number) => {
    if (x1 === y1 && x2 === y2) {
      return x;
    }

    if (x === 0 || x === 1) {
      return x;
    }

    return calcBezier(getTForX(x), y1, y2);
  };
}

const isWebRuntime =
  typeof (globalThis as typeof globalThis & { document?: unknown }).document !==
  "undefined";

/**
 * High-refresh motion contract (60 / 90 / 120 Hz displays):
 * - Prefer transform + opacity only (compositor layer, no layout/paint per frame).
 * - Avoid animating box-shadow, background-color, border-color, width, or height.
 * - Use `motion.useNativeDriver` on native; web Animated still composits transform/opacity.
 * - Respect `useReducedMotion` — snap to end state with duration 0.
 */
export const motion = {
  useNativeDriver: !isWebRuntime,
  cssTransition: {
    duration: "220ms",
    property: "transform, opacity",
    timingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
  },
  duration: {
    fast: 140,
    /** Design mix (v2 kit): press-in and glyph crossfades. */
    micro: 90,
    base: 220,
    bottomNavSelection: 220,
    emphasis: 320,
    heroAutoplayDelay: 3000,
    accordionChevron: 280,
    accordionExpand: 300,
    scorePulse: 1000,
    shimmer: 1500,
    /*
     * Toast dwell. Dwell time IS motion, so it lives beside every other
     * duration rather than as a constant only Toast.tsx can see.
     *
     * `toast` is the confirmation default — long enough to read "Copied!".
     * `toastLong` is the failure default: a failure carries a reason and a
     * next step, so it needs longer. 6000 is not a new number — it is what the
     * app's failure toasts already pass by hand (CustomerGoLinkScreen,
     * CustomerHomeScreen, CustomerCatalogScreens), lifted to a token so the
     * remaining literals have somewhere to point.
     */
    toast: 2500,
    toastLong: 6000,
    /** Design mix (v2 kit): a skeleton's fade-out once content lands. */
    skeletonReveal: 180,
    /* v2 (Gojek-pattern) shell: `statusPulse` is the current-step ring. */
    statusPulse: 1600,
  },
  easing: {
    in: cubicBezier(0.4, 0, 1, 1),
    out: cubicBezier(0.16, 1, 0.3, 1),
    spring: cubicBezier(0.34, 1.56, 0.64, 1),
    standard: cubicBezier(0.4, 0, 0.2, 1),
  },
  /*
   * Physics for a spring driver: these three fields are exactly what RN's
   * own `Animated.spring` reads, no separate physics engine required. The
   * bezier easings above cannot drive a spring: a cubic-bezier has no
   * damping to give it.
   *
   * GoGoSpend drives these through `Animated.spring`
   * (`theme/animatedMotion.ts`'s `runSpringTransform`); the spend screens
   * have no reanimated, and a second animation system in one screen is worse
   * than a slightly less ergonomic API.
   *
   * `bouncy` is RATIONED to moments that are genuinely good news (a save
   * landing, cashback arriving). Overshoot on an ordinary control is the
   * clearest tell of an app imitating premium rather than being it, so the
   * test beside this asserts the other two are critically damped or stiffer.
   */
  spring: {
    /*
     * Controls, chips, segments — arrives and stops.
     *
     * 38, not 26: critical damping for stiffness 340 is 2*sqrt(340) = 36.88,
     * and anything below that overshoots. "Arrives and stops" has to mean it.
     */
    snappy: { damping: 38, stiffness: 340, mass: 1 },
    /** Sheets, cards, layout — travels further, settles softly. */
    gentle: { damping: 30, stiffness: 180, mass: 1 },
    /** Celebratory only. Under-damped on purpose. */
    bouncy: { damping: 14, stiffness: 260, mass: 1 },
    /** Design mix (v2 kit): press release, light and quick (~200ms), no overshoot. */
    press: { damping: 36, stiffness: 520, mass: 0.6 },
    /** Design mix (v2 kit): bottom sheets presenting and snapping back (~350ms). */
    sheet: { damping: 36, stiffness: 300, mass: 1 },
  },
  /*
   * WHICH kind of haptic a moment gets, in the haptic language (owner
   * approved 2026-10-22, extended 2026-10-24; the kinds and how each feels on
   * iOS and Android are in `lib/haptics`): valueChanged, press, commit,
   * success, failure, attention. App code plays a moment only through
   * `lib/hapticMoment`'s `playHaptic`, never `lib/haptics` directly.
   *
   * `"none"` is a real answer and the most important one here. Silence by
   * default, feedback only where something COMMITTED — a phone that buzzes on
   * every touch feels cheap, not expensive. Navigation, scrolling, sheets
   * opening or closing, toasts, typing and signing out are all silent.
   */
  haptic: {
    segmentChange: "valueChanged",
    sheetOpen: "none",
    /**
     * The tap on a primary action. A kit primary button plays it whenever its
     * caller names no moment (`lib/buttonHaptic`, #6058); secondary and text
     * buttons stay silent.
     */
    primaryPress: "press",
    /**
     * Owner approved 2026-10-24: the tap that confirms an irreversible money
     * step (Withdraw "Confirm and withdraw", the GoGoPass purchase). A harder
     * knock than `primaryPress`, because this one is real money. It plays on
     * the tap; `rewardLanded` follows when the server confirms.
     */
    commit: "commit",
    /** A write or request the server confirmed: a save, a sign-in, a code sent, a link it recognised. */
    saveLanded: "success",
    /** The server refused it, or it failed on the way. */
    saveFailed: "failure",
    /**
     * Owner approved 2026-10-24: an action refused short of failure. Nothing
     * was sent and the screen says why (a sign-in method not available yet,
     * an amount under the withdrawal minimum). The Warning feel.
     */
    refused: "attention",
    scroll: "none",
    navigate: "none",
    listPage: "none",
    /** Owner approved 2026-10-24: signing out is silent. Leaving is not good news to celebrate. */
    signedOut: "none",
    /** Design mix (v2 kit): a code copied, a heart or switch flipped. */
    valueCopied: "valueChanged",
    toggle: "valueChanged",
    /**
     * Design mix (v2 kit): real money or a reward the server confirmed — never
     * on tap. A reward figure counting up to a rise plays it once, as the count
     * lands (`useCountUp`'s `reward`).
     */
    rewardLanded: "success",
    /** Design mix (All services edit): a held row lifts to be dragged. */
    dragLift: "press",
    /** Design mix (All services edit): the dragged row takes a new slot. */
    dragStep: "valueChanged",
    /**
     * Owner approved 2026-11-10 (#6058): a pull to refresh was let go and the
     * re-read starts. One tick on release; the refresh landing is silent.
     */
    refreshStart: "valueChanged",
    /** Owner approved 2026-11-10 (#6058): a long press opened a menu (copy, share). */
    longPressMenu: "press",
    /** Owner approved 2026-11-10 (#6058): a stepper or slider moved one step. */
    stepTick: "valueChanged",
    /** Owner approved 2026-11-10 (#6058): a stepper or slider is at its minimum or maximum. */
    stepLimit: "attention",
  },
  scale: {
    hover: 1.01,
    hoverLiftY: -2,
    imageHover: 1.03,
    press: 0.97,
    subtlePress: 0.98,
    /** Design mix (v2 kit): 0.97 of a 48dp tile moves ~1.5dp — invisible. Tiles dip further. */
    tilePress: 0.94,
    tabIconPress: 0.9,
  },
  /** Travel distances (dp) for entrances and rises; transform only. */
  distance: {
    enterY: 12,
    toastY: 16,
    cardRiseY: 24,
  },
  bottomNavSelection: {
    inactiveIconOffsetY: 1,
    inactiveIconScale: 0.96,
    inactiveDotScale: 0.5,
  },
  staggerStep: 50,
  /** A stagger never runs past this many items (~300ms in total). */
  staggerMaxItems: 6,
} as const;

type InteractionTransformOptions = {
  hoverLift?: boolean;
  hovered?: boolean;
  pressed?: boolean;
  pressScale?: number;
  hoverScale?: number;
};

export function getInteractionTransformStyle({
  hoverLift = false,
  hovered = false,
  pressed = false,
  pressScale = motion.scale.press,
  hoverScale = motion.scale.hover,
}: InteractionTransformOptions) {
  const transform = [];

  if (hoverLift) {
    transform.push({ translateY: hovered ? motion.scale.hoverLiftY : 0 });
  }

  const restingScale = hovered && !pressed ? hoverScale : 1;
  transform.push({ scale: pressed ? pressScale : restingScale });

  return { transform };
}

export function getPressedScaleStyle(
  pressed: boolean,
  scale: number = motion.scale.press,
) {
  return getInteractionTransformStyle({ pressed, pressScale: scale });
}
