import { useContext, useEffect, useMemo, useState } from "react";
import { type StyleProp, type TextStyle } from "react-native";
import { NavigationContext } from "expo-router/react-navigation";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import type { TopBrandsPayload } from "@mobile/account/topBrandResource";
import { useFeaturedSearchTerms } from "@mobile/account/useFeaturedSearch";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";

/** Typewriter pacing: type, hold the full term, delete, pause, next term. */
export const TYPING_HINT_TIMING = {
  typeMs: 70,
  holdMs: 1600,
  deleteMs: 35,
  gapMs: 400,
} as const;
const MAX_TERMS = 6;

/** Admin-curated Top Brands names, as the fallback when admin has no featured terms. */
export function topBrandHintTerms(payload: unknown): string[] {
  const data = payload as TopBrandsPayload;
  const rows = data?.dataMobile ?? data?.data ?? [];
  const names: string[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = typeof row?.brand === "string" ? row.brand.trim() : "";
    if (name && row?.disabled !== true && !names.includes(name)) names.push(name);
  }
  return names;
}

export type TypingStep = { readonly text: string; readonly delay: number };

/**
 * The next frame of the typewriter for `term`, from the currently shown
 * `text`: grow one character at a time, hold, then shrink back to empty.
 * `deleting` flips when the full term has been held.
 */
export function nextTypingStep(
  term: string,
  text: string,
  deleting: boolean,
): TypingStep & { readonly deleting: boolean; readonly advance: boolean } {
  if (!deleting) {
    if (text.length < term.length) {
      return { advance: false, deleting: false, delay: TYPING_HINT_TIMING.typeMs, text: term.slice(0, text.length + 1) };
    }
    return { advance: false, deleting: true, delay: TYPING_HINT_TIMING.holdMs, text };
  }
  if (text.length > 0) {
    return { advance: false, deleting: true, delay: TYPING_HINT_TIMING.deleteMs, text: text.slice(0, -1) };
  }
  return { advance: true, deleting: false, delay: TYPING_HINT_TIMING.gapMs, text: "" };
}

/**
 * Home search placeholder that types real suggestions (owner request
 * 2026-09-27): admin featured search terms, else the admin Top Brands names.
 * Decorative only — the search button keeps its own label, so screen readers
 * never hear the typing. Static "Find your next shop" under Reduce Motion,
 * while Home is not focused, or when there is nothing real to suggest. The
 * static placeholder and the typed term are one Text, so the host's
 * `maxFontSizeMultiplier` caps both the same way at large OS text sizes.
 */
export function HomeSearchTypingHint({
  maxFontSizeMultiplier,
  style,
}: {
  maxFontSizeMultiplier?: number;
  style: StyleProp<TextStyle>;
}) {
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const topBrands = useCustomerAccountResource<unknown, TopBrandsPayload>({
    fixtureData: null,
    resourceId: "topBrand",
  });
  const fallback = useMemo(() => topBrandHintTerms(topBrands.data), [topBrands.data]);
  const featured = useFeaturedSearchTerms(fallback);
  const terms = useMemo(() => featured.slice(0, MAX_TERMS), [featured]);
  const termsKey = terms.join("\u0000");

  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);

  const [index, setIndex] = useState(0);
  const [text, setText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const animate = !reducedMotion && focused && terms.length > 0;

  // A new term list starts over from the first term.
  useEffect(() => {
    setIndex(0);
    setText("");
    setDeleting(false);
  }, [termsKey]);

  useEffect(() => {
    if (!animate) return;
    const term = terms[index % terms.length] ?? "";
    const step = nextTypingStep(term, text, deleting);
    const timer = setTimeout(() => {
      setText(step.text);
      setDeleting(step.deleting);
      if (step.advance) setIndex((value) => (value + 1) % terms.length);
    }, step.delay);
    return () => clearTimeout(timer);
  }, [animate, deleting, index, terms, text]);

  const showTyping = animate && text.length > 0;
  return (
    <Text
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      numberOfLines={1}
      style={style}
      testID="home-v2-search-hint"
    >
      {showTyping ? tc('Try "{term}"', { term: text }) : tc("Find your next shop")}
    </Text>
  );
}
