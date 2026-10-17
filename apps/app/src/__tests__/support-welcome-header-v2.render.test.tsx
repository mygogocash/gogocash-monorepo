import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import type * as Reanimated from "react-native-reanimated";
import { withSpring, withTiming } from "react-native-reanimated";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Spy on the animation starters: whether an entrance runs is then a fact, not
// a race against happy-dom's animation frames.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof Reanimated>();
  return {
    ...actual,
    withSpring: vi.fn(actual.withSpring),
    withTiming: vi.fn(actual.withTiming),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

import { SupportWelcomeHeaderV2 } from "@mobile/components/v2/chat/SupportWelcomeHeaderV2";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";
import { v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * The "How can we help?" welcome on a new support conversation. Presentation
 * only: these tests hand it props, then assert its accessible surface, the
 * optional hours line, both palettes and the once-per-session entrance.
 */

const TITLE = "How can we help?";
const SUBTITLE = "Pick a topic or type your question. We reply right here.";
const HOURS = "Mon–Fri 09:00–18:00";

/** "#1F2421" or "rgba(31, 36, 33, 1.00)" → "31,36,33" (react-native-web writes rgba). */
function channels(color: string): string {
  if (color.startsWith("#")) {
    return [1, 3, 5].map((index) => Number.parseInt(color.slice(index, index + 2), 16)).join(",");
  }
  return (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).join(",");
}

function paint(node: Element, property: "color" | "backgroundColor" | "borderTopColor"): string {
  return channels(getComputedStyle(node)[property]);
}

function byId(testID: string): HTMLElement {
  return screen.getByTestId(testID);
}

/** The hours line's text node (the clock icon wrapper comes first). */
function hoursText(): HTMLElement {
  return byId("support-welcome-hours").lastElementChild as HTMLElement;
}

/** The brand-tint plate behind the logo (the badge's previous sibling). */
function plate(): HTMLElement {
  return byId("support-welcome-badge").previousElementSibling as HTMLElement;
}

function renderDark(ui: ReactElement) {
  return render(<ThemePreferenceOverride preference="dark">{ui}</ThemePreferenceOverride>);
}

/** Opacity 1 and an identity transform: nothing left to animate. */
function settled(testID: string): boolean {
  const style = getComputedStyle(byId(testID));
  const opaque = style.opacity === "" || Number(style.opacity) === 1;
  const identity = ["", "none", "scale(1)", "translateY(0px)"].includes(style.transform);
  return opaque && identity;
}

beforeEach(() => {
  resetSessionEntrances();
  vi.mocked(useReducedMotion).mockReturnValue(false);
  vi.mocked(withSpring).mockClear();
  vi.mocked(withTiming).mockClear();
});

describe("SupportWelcomeHeaderV2 — copy", () => {
  it("renders the title as the one header, with the subtitle under it", () => {
    render(<SupportWelcomeHeaderV2 />);

    const headings = screen.getAllByRole("heading");
    expect(headings).toHaveLength(1);
    expect(screen.getByRole("heading", { name: TITLE })).toBe(byId("support-welcome-title"));
    expect(byId("support-welcome-title").textContent).toBe(TITLE);
    expect(byId("support-welcome-subtitle").textContent).toBe(SUBTITLE);
  });

  it("makes no response-time promise", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel={HOURS} />);

    expect(byId("support-welcome").textContent).not.toMatch(
      /\bwithin\b|\bminutes?\b|24\/7|instantly|immediately|right away|\bsoon\b/i,
    );
  });

  it.each([
    ["omitted", undefined],
    ["null", null],
    ["blank", "   "],
  ])("shows no hours line when the hours label is %s", (_label, hoursLabel) => {
    render(<SupportWelcomeHeaderV2 hoursLabel={hoursLabel} />);

    expect(screen.queryByTestId("support-welcome-hours")).toBeNull();
    expect(byId("support-welcome").textContent).not.toContain("Support hours");
  });

  it("shows the trimmed support hours when the thread has them", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel={`  ${HOURS} `} />);

    expect(byId("support-welcome-hours").textContent).toBe(`Support hours: ${HOURS}`);
  });

  it("uses the caller's testID for every part", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel={HOURS} testID="welcome-x" />);

    for (const part of ["", "-art", "-badge", "-copy", "-title", "-subtitle", "-hours"]) {
      expect(byId(`welcome-x${part}`)).toBeTruthy();
    }
  });
});

describe("SupportWelcomeHeaderV2 — palettes", () => {
  it("paints the light palette: strong ink title, neutral caption, brand-tint plate", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel={HOURS} />);

    const caption = channels(v2StatusTone(lightColors, "neutral").fg);
    expect(paint(byId("support-welcome-title"), "color")).toBe(channels(v2Surfaces(lightColors).inkStrong));
    expect(paint(byId("support-welcome-subtitle"), "color")).toBe(caption);
    expect(paint(hoursText(), "color")).toBe(caption);
    expect(paint(plate(), "backgroundColor")).toBe(channels(lightColors.primarySoft));
    expect(paint(byId("support-welcome-badge"), "backgroundColor")).toBe(
      channels(getServiceTone(lightColors, "shop").solid),
    );
    expect(paint(byId("support-welcome-badge"), "borderTopColor")).toBe(channels(v2Surfaces(lightColors).page));
  });

  it("paints the dark palette from the dark tokens, not the light ones", () => {
    renderDark(<SupportWelcomeHeaderV2 hoursLabel={HOURS} />);

    const caption = channels(v2StatusTone(darkColors, "neutral").fg);
    expect(paint(byId("support-welcome-title"), "color")).toBe(channels(v2Surfaces(darkColors).inkStrong));
    expect(paint(byId("support-welcome-subtitle"), "color")).toBe(caption);
    expect(paint(hoursText(), "color")).toBe(caption);
    expect(paint(plate(), "backgroundColor")).toBe(channels(darkColors.primarySoft));
    // The ring matches the dark page, so the chat badge still reads as cut out.
    expect(paint(byId("support-welcome-badge"), "borderTopColor")).toBe(channels(v2Surfaces(darkColors).page));
    expect(paint(byId("support-welcome-title"), "color")).not.toBe(channels(v2Surfaces(lightColors).inkStrong));
  });
});

describe("SupportWelcomeHeaderV2 — entrance", () => {
  it("plays once on its first mount in a session: the art pops, the copy rises", () => {
    render(<SupportWelcomeHeaderV2 />);

    expect(getComputedStyle(byId("support-welcome-art")).opacity).toBe("0");
    expect(getComputedStyle(byId("support-welcome-copy")).opacity).toBe("0");
    expect(withSpring).toHaveBeenCalledTimes(1);
    expect(withTiming).toHaveBeenCalledTimes(1);
  });

  it("starts settled when it remounts later in the same session", () => {
    render(<SupportWelcomeHeaderV2 />).unmount();
    vi.mocked(withSpring).mockClear();
    vi.mocked(withTiming).mockClear();

    render(<SupportWelcomeHeaderV2 />);

    expect(settled("support-welcome-art")).toBe(true);
    expect(settled("support-welcome-copy")).toBe(true);
    expect(withSpring).not.toHaveBeenCalled();
    expect(withTiming).not.toHaveBeenCalled();
  });

  it("plays no entrance under Reduce Motion and paints the header at rest", () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);

    render(<SupportWelcomeHeaderV2 />);

    expect(withSpring).not.toHaveBeenCalled();
    expect(withTiming).not.toHaveBeenCalled();
    expect(settled("support-welcome-art")).toBe(true);
    expect(settled("support-welcome-copy")).toBe(true);
  });
});

describe("SupportWelcomeHeaderV2 — accessibility", () => {
  it("hides the decorative art and the clock icon from assistive tech", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel={HOURS} />);

    expect(byId("support-welcome-art").getAttribute("aria-hidden")).toBe("true");
    expect(byId("support-welcome-hours").firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    for (const image of byId("support-welcome-art").querySelectorAll("img")) {
      expect(image.getAttribute("alt") ?? "").toBe("");
    }
  });

  it("reads the title, the subtitle and the hours as text a screen reader reaches", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel={HOURS} />);

    for (const node of [byId("support-welcome-title"), byId("support-welcome-subtitle"), hoursText()]) {
      expect(node.closest("[aria-hidden='true']")).toBeNull();
    }
  });

  it("never truncates its copy, so large text wraps instead of clipping", () => {
    render(<SupportWelcomeHeaderV2 hoursLabel="Monday to Saturday 09:00–21:00, closed on public holidays" />);

    for (const node of [byId("support-welcome-title"), byId("support-welcome-subtitle"), hoursText()]) {
      const style = getComputedStyle(node);
      expect(style.whiteSpace).not.toBe("nowrap");
      expect(style.textOverflow).not.toBe("ellipsis");
      expect(style.getPropertyValue("-webkit-line-clamp")).toBe("");
    }
  });
});
