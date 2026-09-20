import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Same seam the sibling referral render suite mocks: expo-localization reaches a native
// global happy-dom does not provide, and device locale is not what is under test here.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

/*
 * Owner call 2026-08-15, shown in preview as option B of four and picked there: the
 * Refer & Earn card becomes two-tone — the heading sits on a green band, and the two copy
 * controls move onto their own mint panel — matching the My Wallet hero the owner pointed
 * at. Their one amendment to the previewed design: the panel is rounded on ALL FOUR sides
 * rather than joining the band, so it reads as a capsule floating on the green.
 *
 * The CONTENT and the BEHAVIOUR do not move. Same two copy controls, same order, same
 * social row, same labels — only the surfaces behind them change. `referral-earn-card-aligned`
 * still owns the shape of the controls themselves.
 */
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const rawSource = readFileSync(
  resolve(mobileRoot, "src/screens/CustomerReferralScreen.tsx"),
  "utf8",
);
/*
 * Comments stripped before matching: the gradient's own comment names `backgroundImage` to
 * explain what it is avoiding, and a source-signal assertion must not read prose as code.
 */
const source = rawSource
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

/** happy-dom reports colours as `rgba(r, g, b, a)`; normalise to the channel triplet. */
function channels(color: string): string {
  return (color.match(/[\d.]+/g) ?? []).slice(0, 3).join(",");
}

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        FavoriteBrandsProvider,
        {},
        createElement(ToastProvider, {}, createElement(CustomerReferralScreen)),
      ),
    ),
  );
}

/** The panel the two copy controls share — found by test id, not by a generated class. */
function copyPanel(): HTMLElement {
  const panel = screen.getByTestId("referral-earn-panel");
  // Asserted, not assumed: a panel that does not actually contain the copy controls would
  // make every measurement below meaningless.
  expect(
    panel.contains(screen.getByLabelText("Copy referral link")),
    "the panel holds the copy controls",
  ).toBe(true);
  expect(panel.contains(screen.getByLabelText("Copy referral code"))).toBe(true);
  return panel;
}

describe("Refer & Earn — two-tone card", () => {
  it("copy panel > given the card renders > then all four corners are rounded", () => {
    renderScreen();
    const style = getComputedStyle(copyPanel());
    const corners = [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ];

    // The owner's amendment. Previewed with square bottom corners joining the band;
    // asked for a capsule instead, so a zero on ANY corner is the old shape.
    expect(new Set(corners).size, `corners differ: ${corners.join(" / ")}`).toBe(1);
    expect(Number.parseFloat(corners[0])).toBeGreaterThan(0);
  });

  it("copy panel > given rounded corners and a gradient fill > then it clips its fill", () => {
    renderScreen();
    // LinearGradientFill lays an absolutely-positioned Svg over the whole box; without
    // overflow hidden its square corners poke past the radius on native.
    //
    // Asserted per axis: happy-dom leaves the `overflow` SHORTHAND empty even when the
    // longhands resolve, so reading the shorthand would pass this on a card that clips
    // nothing.
    const style = getComputedStyle(copyPanel());
    expect(style.overflowX).toBe("hidden");
    expect(style.overflowY).toBe("hidden");
  });

  it("band > given the heading sits on green > then it reads DARK, and passes", () => {
    renderScreen();

    /*
     * Reversed on 2026-09-10, after measuring instead of estimating.
     *
     * This assertion used to pin white, on the stated grounds that "#102217 on
     * #00AA80 is 1.9:1". That figure is wrong — it measures 5.5:1. The colour
     * that actually failed was the one it chose:
     *
     *   white     on #33D9AD (dark theme band)   1.80:1
     *   #CFF5E8   on #33D9AD                     1.53:1
     *   #04231B   on #33D9AD                     9.25:1
     *   #04231B   on #00AA80 (light theme band)  5.60:1
     *
     * Large text needs 3:1, so both of the old values shipped under the floor —
     * unreadable in sunlight and for anyone with low vision. `onPrimaryDark`
     * exists for exactly this ground and its own comment already recorded the
     * 9.25:1; the two comments disagreed and this one was the wrong half.
     *
     * Hierarchy comes from size and weight — 26/800 against 15/400 — not from
     * lightness, so nothing is lost by making both lines dark.
     */
    const heading = channels(
      getComputedStyle(screen.getByText("Refer & Earn")).color,
    );
    const subtitle = channels(
      // The subtitle is derived from the live rewards now, not fixed copy —
      // it stops mid-sentence otherwise. Same element, same style role.
      getComputedStyle(
        screen.getByText("Two ways to earn when a friend joins you."),
      ).color,
    );

    expect(heading, "onPrimaryDark #04231B").toBe("4,35,27");
    expect(subtitle, "onPrimaryDark #04231B").toBe("4,35,27");
    expect(heading, "white was 1.80:1 on this band").not.toBe("255,255,255");
    expect(subtitle, "#CFF5E8 was 1.53:1 on this band").not.toBe("207,245,232");
  });

  it("copy panel > given the band around it > then it spans the band's full width", () => {
    renderScreen();

    /*
     * Owner call 2026-08-15, second pass: the capsule fills the band edge to edge, as it did
     * in the preview. It was inset by the band's own 16 either side.
     *
     * Measured as "no horizontal inset survives between the two" rather than by comparing
     * pixel widths: happy-dom does not lay out, so every offsetWidth here is 0 and a width
     * comparison would pass on any two elements. The browser check covers the real pixels.
     */
    const panel = copyPanel();
    const band = panel.parentElement as HTMLElement;
    const bandStyle = getComputedStyle(band);
    const panelStyle = getComputedStyle(panel);

    for (const [what, value] of [
      ["band padding-left", bandStyle.paddingLeft],
      ["band padding-right", bandStyle.paddingRight],
      ["panel margin-left", panelStyle.marginLeft],
      ["panel margin-right", panelStyle.marginRight],
    ]) {
      expect(
        value === "" || Number.parseFloat(value) === 0,
        `${what} must not inset the capsule (got ${value || "unset"})`,
      ).toBe(true);
    }

    // The heading keeps its own inset — dropping the band's padding must not shove the
    // title and subtitle against the card edge.
    const headingInset = getComputedStyle(
      screen.getByText("Refer & Earn").parentElement as HTMLElement,
    ).paddingLeft;
    expect(Number.parseFloat(headingInset)).toBeGreaterThan(0);
  });

  it("band > given the capsule ends it > then no green shows below the capsule", () => {
    renderScreen();

    /*
     * Owner call 2026-08-15, third pass: the band closes ON the capsule. It was leaving a
     * 16pt green strip between the capsule's bottom edge and the white body below.
     *
     * The band's TOP inset stays — that is the gap above the heading, not below the capsule.
     */
    const panel = copyPanel();
    const band = panel.parentElement as HTMLElement;
    const bandStyle = getComputedStyle(band);

    // The capsule is the band's last child, so the band's bottom padding IS the green strip.
    expect(band.lastElementChild, "the capsule closes the band").toBe(panel);
    expect(Number.parseFloat(bandStyle.paddingBottom) || 0).toBe(0);
    expect(Number.parseFloat(bandStyle.paddingTop)).toBeGreaterThan(0);

    /*
     * Zero padding is not enough on its own. The band sits BEHIND the capsule and is exactly
     * as wide, so the capsule's two rounded bottom corners are transparent windows onto it —
     * green wedges roughly 6pt at their thickest, below the capsule's edge in every sense
     * that matters to someone looking at the card.
     *
     * They disappear when the band's own bottom curve matches the capsule's, which is only
     * true while the two radii are equal.
     */
    const panelStyle = getComputedStyle(panel);
    expect(bandStyle.borderBottomLeftRadius).toBe(panelStyle.borderBottomLeftRadius);
    expect(bandStyle.borderBottomRightRadius).toBe(panelStyle.borderBottomRightRadius);
    expect(Number.parseFloat(bandStyle.borderBottomLeftRadius)).toBeGreaterThan(0);
  });

  it("panel labels > given the mint fill under them > then they clear AA on every stop", () => {
    renderScreen();

    /*
     * The two field labels moved from the card's white onto the painted mint sweep, and the
     * shared `colors.muted` does not survive the move: 2.16:1 on the blue stop, 3.10:1 on
     * the lightest. Both copy controls are labelled by it, so an unreadable label here is
     * an unreadable card.
     */
    const relativeLuminance = (hex: string) =>
      [1, 3, 5]
        .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a: string, b: string) => {
      const [x, y] = [relativeLuminance(a), relativeLuminance(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const toHex = (rgb: string) =>
      `#${(rgb.match(/[\d.]+/g) ?? [])
        .slice(0, 3)
        .map((v) => Number(v).toString(16).padStart(2, "0"))
        .join("")}`;

    const label = toHex(
      getComputedStyle(screen.getByText("Share your referral link")).color,
    );
    // Every stop of EARN_PANEL_STOPS — a label only readable over part of the sweep is not
    // readable. Mint sweep (green family, harmonised with the band — the old sky-blue
    // start fought it).
    for (const stop of ["#93d8b4", "#b9e9d2", "#d6f3e3"]) {
      expect(
        contrast(label, stop),
        `${label} on ${stop} clears the 4.5:1 body-text bar`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("gradient > given the mint panel > then it is painted with Svg, not backgroundImage", () => {
    // `backgroundImage` is react-native-web only: the browser fades, the shipped phone
    // paints the flat fallback. LinearGradientFill is the one way this app draws one.
    expect(source).toContain("LinearGradientFill");
    expect(source).not.toContain("backgroundImage");
  });

  it("content > given the new surfaces > then the card still holds exactly what it held", () => {
    renderScreen();

    for (const label of [
      "Copy referral link",
      "Copy referral code",
      "Facebook",
      "LinkedIn",
      "Instagram",
      "X",
    ]) {
      expect(screen.getByLabelText(label), `${label} survived the redesign`).toBeTruthy();
    }
    expect(
      screen.getByText("Two ways to earn when a friend joins you."),
    ).toBeTruthy();
    /*
     * …and the two rewards it summarises. They are rows led by their NUMBER
     * since 2026-09-10: the long titles ("Cash, every time they shop") moved
     * behind each row's own "View more", because two full cards of copy sat
     * between the promise and the share control and pushed the link — this
     * page's whole job — off the first screen of a phone.
     *
     * The figures still have to be on screen at rest. They are the reason
     * anyone shares.
     */
    expect(screen.getByText("15%"), "the cash figure").toBeTruthy();
    expect(screen.getByText("200"), "the points figure").toBeTruthy();
    expect(screen.getAllByRole("button", { name: /View more/i }).length).toBe(2);
    expect(screen.getByText("Share your referral link")).toBeTruthy();
    expect(screen.getByText("Referral code")).toBeTruthy();
    expect(screen.getByText("Share referral link on social media")).toBeTruthy();
  });
});
