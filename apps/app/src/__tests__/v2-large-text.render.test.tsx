import { createElement, forwardRef, useEffect, type ComponentRef } from "react";
import { StyleSheet, type TextProps } from "react-native";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 at 200% system text size (owner-approved Android device pass 2026-09-27,
 * font_scale 2.0). The screenshots showed tab labels broken mid-word
 * ("Hom e", "Activi ty"), service tiles split the same way ("Favorit",
 * "GoGoTr"), the Home tagline clipped by its fixed 64dp row, and the Top
 * Brands card cutting its cashback rate in half.
 *
 * happy-dom does no OS font scaling, so the test does the scaling itself: it
 * records the props every AppText receives and applies what the platform
 * would — the effective multiplier is the OS scale, capped by
 * maxFontSizeMultiplier when that is 1 or more (0 or unset means no cap).
 */

const OS_FONT_SCALE = 2;

const state = vi.hoisted(() => ({
  fontScale: 2,
  locale: "en" as "en" | "th" | "vi",
  /** The render harness is react-native-web; a case may play native instead. */
  os: "web" as "web" | "ios" | "android",
  pathname: "/",
  push: vi.fn(),
  width: 390,
}));

const textProps = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Platform: new Proxy(actual.Platform, {
      get: (target, key, receiver) =>
        key === "OS" ? state.os : Reflect.get(target, key, receiver),
    }),
    useWindowDimensions: () => ({
      fontScale: state.fontScale,
      height: 844,
      scale: 2,
      width: state.width,
    }),
  };
});

vi.mock("@mobile/theme/AppText", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/AppText")>();
  const RecordingText = forwardRef<ComponentRef<typeof actual.Text>, TextProps>(
    function RecordingText(props, ref) {
      if (typeof props.children === "string") {
        textProps.set(props.children, props as Record<string, unknown>);
      }
      return createElement(actual.Text, { ...props, ref });
    },
  );
  return { ...actual, Text: RecordingText };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => ({}),
    usePathname: () => state.pathname,
    useRouter: () => ({
      dismissTo: vi.fn(),
      navigate: state.push,
      push: state.push,
      replace: vi.fn(),
    }),
  };
});

// The harness stubs useCopy to English; a Thai case swaps in the real catalog.
vi.mock("@mobile/i18n/useCopy", async (importOriginal) => {
  const stub = await importOriginal<typeof import("@mobile/i18n/useCopy")>();
  const { translateCopy } = await import("@mobile/i18n/messages");
  return {
    ...stub,
    useCopy: () => {
      const english = stub.useCopy();
      return (copy: string, values?: Readonly<Record<string, string | number>>) =>
        state.locale === "en" ? english(copy, values) : translateCopy(copy, state.locale, values);
    },
  };
});

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));

// Mounted only with EXPO_PUBLIC_ENABLE_CHAT_HUB at "1": reports that the
// market has Messages, so the bar's last tab is named Message.
vi.mock("@mobile/chat/ActivityTabUnreadSource", () => ({
  ActivityTabUnreadSource: ({
    onChatsChange,
  }: {
    onChatsChange?: (chats: "available") => void;
  }) => {
    useEffect(() => onChatsChange?.("available"), [onChatsChange]);
    return null;
  },
  lastReportedChatsAvailability: () => "available",
}));

import type { TopBrandCard } from "@mobile/account/topBrandResource";
import {
  getScaledLargeBrandCardMetrics,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import {
  PILL_TAB_FIT_MIN_FONT_SCALE,
  PillTabs,
  pillTabFitLabelLines,
} from "@mobile/components/v2/PillTabs";
import { ServiceTile } from "@mobile/components/v2/ServiceTile";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { translateCopy } from "@mobile/i18n/messages";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { resolveCustomerV2PrimaryItems } from "@mobile/navigation/customerShellVariant";
import { HOME_V2_GREETING_ROW, HomeV2Header } from "@mobile/screens/home/HomeV2Header";
import { HomeV2BrandRail } from "@mobile/screens/home/HomeV2TopBrandsRail";
import { MessageModuleTabsV2 } from "@mobile/screens/v2/activity/CustomerActivityV2Screen";
import type { ActivityHub } from "@mobile/screens/v2/activity/messages/useActivityHub";

const THAI_SCRIPT = /[\u0E00-\u0E7F]/u;

beforeEach(() => {
  state.fontScale = OS_FONT_SCALE;
  state.locale = "en";
  state.os = "web";
  state.pathname = "/";
  state.width = 390;
  state.push.mockReset();
  textProps.clear();
  resetSessionEntrances();
});

function propsFor(text: string): Record<string, unknown> {
  const props = textProps.get(text);
  if (!props) throw new Error(`No AppText rendered "${text}"`);
  return props;
}

/** What the platform multiplies this text's fontSize and lineHeight by. */
function effectiveScale(props: Record<string, unknown>): number {
  const cap = props.maxFontSizeMultiplier;
  return typeof cap === "number" && cap >= 1
    ? Math.min(OS_FONT_SCALE, cap)
    : OS_FONT_SCALE;
}

function lineHeightOf(props: Record<string, unknown>): number {
  const flat = StyleSheet.flatten(props.style as TextProps["style"]) as {
    lineHeight?: number;
  };
  if (typeof flat?.lineHeight !== "number") throw new Error("No lineHeight");
  return flat.lineHeight;
}

/** Dense chrome may cap, but must still grow, and never past the device pass's 2x. */
function expectChromeCap(props: Record<string, unknown>) {
  const cap = props.maxFontSizeMultiplier;
  expect(typeof cap).toBe("number");
  expect(cap as number).toBeGreaterThan(1);
  expect(cap as number).toBeLessThanOrEqual(1.5);
}

describe("v2 bottom bar at 200% text", () => {
  it("keeps every tab label on one line, capped, so no word is split under its icon", () => {
    render(
      createElement(
        CustomerShellContext.Provider,
        { value: "v2" },
        createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
      ),
    );

    // The chat flag is unset here, as in production: the Message tab is named
    // Activity (the longer of its two names).
    for (const label of ["Home", "GoGoLink", "Quest", "Activity"]) {
      const props = propsFor(label);
      expect(props.numberOfLines, label).toBe(1);
      // Native shrinks a label that still does not fit rather than cutting it.
      expect(props.adjustsFontSizeToFit, label).toBe(true);
      expectChromeCap(props);
      // The tab keeps its full name for screen readers either way.
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  // Thai sets no spaces between words, so "one word, one line" would read every
  // Thai tab as one word. It keeps the legacy two lines instead: at 1x a short
  // tab fits on its first line untouched (never shrunk), and at 2x it wraps
  // between dictionary words before native ever shrinks it.
  for (const fontScale of [1, 2]) {
    it(`gives Thai tab labels the legacy two lines at ${fontScale}x, still capped and shrink-to-fit`, () => {
      state.fontScale = fontScale;
      state.locale = "th";
      render(
        createElement(
          CustomerShellContext.Provider,
          { value: "v2" },
          createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
        ),
      );

      const home = translateCopy("Home", "th");
      expect(THAI_SCRIPT.test(home), home).toBe(true);
      expect(propsFor(home).numberOfLines).toBe(2);

      for (const item of resolveCustomerV2PrimaryItems({ messages: false })) {
        const label = translateCopy(item.label, "th");
        const props = propsFor(label);
        // "GoGoLink" stays a single Latin word on one line in Thai too.
        expect(props.numberOfLines, label).toBe(THAI_SCRIPT.test(label) ? 2 : 1);
        expect(props.adjustsFontSizeToFit, label).toBe(true);
        expectChromeCap(props);
        expect(screen.getByRole("button", { name: label })).toBeTruthy();
      }
    });
  }
});

describe("v2 Message tab at 200% text (chat flag on)", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["en", "Message", 1],
    ["th", "ข้อความ", 2],
    ["vi", "Tin nhắn", 2],
  ] as const)("%s: %s keeps %i line(s), capped and shrink-to-fit", (locale, label, lines) => {
    state.locale = locale;
    render(
      createElement(
        CustomerShellContext.Provider,
        { value: "v2" },
        createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
      ),
    );
    expect(
      resolveCustomerV2PrimaryItems({ messages: true }).map((item) =>
        translateCopy(item.label, locale),
      ),
    ).toContain(label);
    const props = propsFor(label);
    expect(props.numberOfLines, label).toBe(lines);
    expect(props.adjustsFontSizeToFit, label).toBe(true);
    expectChromeCap(props);
    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  });
});

describe("Message module tabs at 320dp and 200% text", () => {
  /** A signed-in member with Messages and a capped server count ("99+"). */
  const hub: ActivityHub = {
    view: { tabs: ["messages", "promos", "activity"], segment: "activity" },
    chats: "available",
    signedIn: true,
    hostDefault: "activity",
    selectSegment: () => {},
    chat: {
      updates: {
        kind: "ready",
        data: {
          unread_count: 99,
          has_more_unread: true,
          latest: null,
        } as never,
      },
      support: { kind: "off" },
      refresh: async () => {},
    },
  };

  const cases = [
    ["en", ["Messages 99+", "Promos", "Activity"]],
    ["vi", ["Tin nhắn 99+", "Khuyến mãi", "Hoạt động"]],
    ["th", ["ข้อความ 99+", "โปรโมชัน", "กิจกรรม"]],
  ] as const;

  function expectSpokenCount(locale: "en" | "th" | "vi") {
    // The count is never only a number to a screen reader, on any platform.
    expect(
      screen.getByRole("tab", {
        name: translateCopy("Messages, {count} unread", locale, { count: "99+" }),
      }),
    ).toBeTruthy();
  }

  it.each(cases)("native %s: every tab label stays on one line, capped, shrinking before it truncates", (locale, labels) => {
    state.os = "android";
    state.width = 320;
    state.locale = locale;
    render(createElement(MessageModuleTabsV2, { hub }));

    for (const label of labels) {
      const props = propsFor(label);
      expect(props.numberOfLines, label).toBe(1);
      expect(props.adjustsFontSizeToFit, label).toBe(true);
      expect(props.minimumFontScale, label).toBe(PILL_TAB_FIT_MIN_FONT_SCALE);
      expectChromeCap(props);
    }
    expectSpokenCount(locale);
  });

  // react-native-web ignores adjustsFontSizeToFit, so one line ended "Messages
  // 99+" in an ellipsis at 320px, and every Vietnamese tab at 200% text. A
  // phrase (or Thai) wraps between its words instead; a one-word Latin label
  // keeps one line, so it is never split mid-word.
  it.each([
    ["en", { "Messages 99+": 2, Promos: 1, Activity: 1 }],
    ["vi", { "Tin nhắn 99+": 2, "Khuyến mãi": 2, "Hoạt động": 2 }],
    ["th", { "ข้อความ 99+": 2, "โปรโมชัน": 2, "กิจกรรม": 2 }],
  ] as const)("web %s: a phrase wraps between its words instead of truncating", (locale, expected) => {
    state.width = 320;
    state.locale = locale;
    render(createElement(MessageModuleTabsV2, { hub }));

    for (const [label, lines] of Object.entries(expected)) {
      const props = propsFor(label);
      expect(props.numberOfLines, label).toBe(lines);
      expect(pillTabFitLabelLines(label, "web"), label).toBe(lines);
      const flat = StyleSheet.flatten(props.style as TextProps["style"]) as {
        textAlign?: string;
      };
      expect(flat.textAlign, label).toBe(lines > 1 ? "center" : undefined);
      expectChromeCap(props);
    }
    // The same labels stay on one line on native.
    for (const label of Object.keys(expected)) {
      expect(pillTabFitLabelLines(label, "ios"), label).toBe(1);
      expect(pillTabFitLabelLines(label, "android"), label).toBe(1);
    }
    expectSpokenCount(locale);
  });

  it.each(["web", "ios"] as const)("%s: other PillTabs callers keep today's uncapped, one-line text", (os) => {
    state.os = os;
    render(
      createElement(PillTabs<"monthly" | "yearly">, {
        accessibilityLabel: "Plan",
        onChange: () => {},
        options: [
          { id: "monthly", label: "Monthly" },
          { id: "yearly", label: "Yearly" },
        ],
        value: "monthly",
      }),
    );
    const props = propsFor("Monthly");
    expect(props.numberOfLines).toBe(1);
    expect(props.maxFontSizeMultiplier).toBeUndefined();
    expect(props.adjustsFontSizeToFit).toBeUndefined();
    expect(props.minimumFontScale).toBeUndefined();
  });
});

describe("v2 service tiles at 200% text", () => {
  function tile(label: string) {
    return render(
      createElement(ServiceTile, {
        accessibilityLabel: label,
        entranceKey: "large-text",
        id: "gototrack",
        index: 0,
        label,
        onPress: vi.fn(),
      }),
    );
  }

  it("keeps a one-word label on one line, capped and shrink-to-fit", () => {
    tile("GoGoTrack");
    const props = propsFor("GoGoTrack");
    expect(props.numberOfLines).toBe(1);
    expect(props.adjustsFontSizeToFit).toBe(true);
    expectChromeCap(props);
  });

  it("lets a two-word translation wrap between its words", () => {
    tile("Khuyến mãi");
    expect(propsFor("Khuyến mãi").numberOfLines).toBe(2);
    expectChromeCap(propsFor("Khuyến mãi"));
  });

  // Catalog Thai, not made-up strings: at 13sp neither fits one 80dp tile line
  // on a 360dp phone even at 1x, so one line shrank them on native and cut
  // them with an ellipsis on web. Two lines wrap them between words.
  for (const fontScale of [1, 2]) {
    it(`gives a Thai label the legacy two lines at ${fontScale}x, capped and shrink-to-fit`, () => {
      state.fontScale = fontScale;
      for (const english of ["Favorites", "My Rating Score"]) {
        const label = translateCopy(english, "th");
        expect(THAI_SCRIPT.test(label), label).toBe(true);
        const { unmount } = tile(label);
        const props = propsFor(label);
        expect(props.numberOfLines, label).toBe(2);
        expect(props.adjustsFontSizeToFit, label).toBe(true);
        expectChromeCap(props);
        unmount();
      }
    });
  }
});

describe("Home v2 greeting at 200% text", () => {
  it("fits both lines inside the fixed greeting row the fold animation is built on", () => {
    render(createElement(HomeV2Header, { greetingName: "Ana Lim", onSearch: vi.fn() }));
    const greeting = propsFor("Hi Ana!");
    const tagline = propsFor("Every shop starts here.");
    expectChromeCap(greeting);
    expectChromeCap(tagline);
    // Two line boxes plus the 2dp gap of the copy column.
    const stack =
      lineHeightOf(greeting) * effectiveScale(greeting) +
      2 +
      lineHeightOf(tagline) * effectiveScale(tagline);
    expect(stack).toBeLessThanOrEqual(HOME_V2_GREETING_ROW);
    expect(greeting.numberOfLines).toBe(1);
    expect(tagline.numberOfLines).toBe(1);
  });
});

describe("Home v2 Top Brands card at 200% text", () => {
  const card: TopBrandCard = {
    brand: "Shopee",
    cashback: "12.25%",
    href: "/shop/abc",
    id: "abc",
    label: "Grab Coupon",
    logoUri: "",
    showGrabCoupon: false,
    tint: "#6366F1",
  };

  function renderedCard() {
    const button = screen.getByRole("button", { name: "Shopee" });
    const style = getComputedStyle(button);
    return {
      height: Number.parseFloat(style.height),
      width: Number.parseFloat(style.width),
    };
  }

  it("grows the card so the name and the cashback rate are never clipped", () => {
    render(createElement(HomeV2BrandRail, { brands: [card] }));
    const { height, width } = renderedCard();
    const m = getScaledLargeBrandCardMetrics(width, PHONE_CARD_SCALE);

    const title = propsFor("Shopee");
    const rate = propsFor("12.25%");
    // Money keeps scaling with the OS setting (it may be capped, never frozen).
    expect(effectiveScale(rate)).toBeGreaterThan(1);
    expect(effectiveScale(propsFor("Cashback up to"))).toBeLessThanOrEqual(
      effectiveScale(rate),
    );
    expect(title.numberOfLines).toBe(1);

    const needed =
      (m.padding + m.border) * 2 +
      m.logoSquare +
      m.metaSpacing * 2 +
      m.titleLineHeight * effectiveScale(title) +
      m.cashbackRowHeight * effectiveScale(rate);
    expect(height).toBeGreaterThanOrEqual(needed);
  });

  it("keeps today's exact card at the default text size", () => {
    state.fontScale = 1;
    render(createElement(HomeV2BrandRail, { brands: [card] }));
    const { height, width } = renderedCard();
    expect(height).toBeCloseTo(
      getScaledLargeBrandCardMetrics(width, PHONE_CARD_SCALE).cardHeight,
      5,
    );
  });
});
