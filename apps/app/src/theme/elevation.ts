import type { ViewStyle } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";

/**
 * The four depths GoGoSpend's premium direction distinguishes. `ground` is
 * the page itself — no lift, no shadow. Everything above it should read as
 * progressively closer to the glass: a resting `card`, a `raised` block that
 * calls out one action, and a `floating` surface (sheets, the add panel)
 * that sits above everything else on screen.
 */
export type ElevationLevel = "ground" | "card" | "raised" | "floating";

/*
 * Deliberately narrower than `Pick<ViewStyle, ...>`: RN types these fields as
 * `AnimatableNumericValue` (`number | Animated.AnimatedNode`) so a shadow can
 * be driven by a native driver, but every value this module produces is a
 * plain static number. This is what `elevationFor` actually returns;
 * `satisfies ViewStyle` below still proves the shape is a valid RN style.
 */
type ShadowSpec = {
  shadowOffset: { width: number; height: number };
  shadowOpacity: number;
  shadowRadius: number;
  elevation: number;
};

const GROUND_SHADOW: ShadowSpec = {
  shadowOffset: { width: 0, height: 0 },
  shadowOpacity: 0,
  shadowRadius: 0,
  elevation: 0,
};

/*
 * Light leans on soft spread: a bright page can afford a wide, faint shadow
 * and still read as a gentle lift. Radius grows level over level while
 * opacity stays low throughout.
 */
const LIGHT_SHADOWS: Record<Exclude<ElevationLevel, "ground">, ShadowSpec> = {
  card: {
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  raised: {
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 4,
  },
  floating: {
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 20,
    elevation: 8,
  },
};

/*
 * Dark leans on darker and tighter: a light-opacity shadow simply disappears
 * against the #0F1110 ground, so depth comes from higher opacity and a
 * closer, smaller-radius spread rather than a wide soft one.
 */
const DARK_SHADOWS: Record<Exclude<ElevationLevel, "ground">, ShadowSpec> = {
  card: {
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.3,
    shadowRadius: 3,
    elevation: 2,
  },
  raised: {
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.38,
    shadowRadius: 7,
    elevation: 4,
  },
  floating: {
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.46,
    shadowRadius: 14,
    elevation: 8,
  },
};

/** Shared shadow hue for both themes — only opacity/spread/offset differ above. */
const SHADOW_COLOR = "#000000";

/*
 * No explicit `: ViewStyle` annotation here on purpose: an explicit
 * annotation widens the return type callers see to RN's own field types
 * (`AnimatableNumericValue`), which is exactly what `ShadowSpec` above
 * avoids. `satisfies ViewStyle` still checks that the concrete shape below
 * is assignable to `ViewStyle` — i.e. a valid RN style object — without
 * losing the precise, plain-`number` typing this module actually returns.
 */
export function elevationFor(colors: ThemeColors, level: ElevationLevel) {
  if (level === "ground") {
    return { shadowColor: SHADOW_COLOR, ...GROUND_SHADOW } satisfies ViewStyle;
  }
  const spec = pickThemed(colors, LIGHT_SHADOWS, DARK_SHADOWS)[level];
  return { shadowColor: SHADOW_COLOR, ...spec } satisfies ViewStyle;
}

/** `card` colours are `#RRGGBB` in both palettes — see colorPalettes.ts. */
function hexToRgba(hex: string, alpha: number): string {
  const normalized = hex.replace("#", "");
  const r = parseInt(normalized.substring(0, 2), 16);
  const g = parseInt(normalized.substring(2, 4), 16);
  const b = parseInt(normalized.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Alpha for the opaque fallback when a BlurView can't render (see CustomerMobileBottomNav.tsx). */
const GLASS_FALLBACK_ALPHA = 0.7;

/**
 * The 18px blur the approved GoGoSpend design calls for (matches the bottom
 * nav's BlurView, see CustomerMobileBottomNav.tsx). `backgroundColor` is the
 * opaque colour a screen paints BEHIND that blur, or instead of it on a
 * platform/path where blur isn't available — piece 2 wires an actual
 * `BlurView` up to these two values, this task only produces the data.
 */
const GLASS_BLUR_AMOUNT = 18;

export function materialGlass(colors: ThemeColors): {
  backgroundColor: string;
  blurAmount: number;
} {
  return {
    backgroundColor: hexToRgba(colors.card, GLASS_FALLBACK_ALPHA),
    blurAmount: GLASS_BLUR_AMOUNT,
  };
}
