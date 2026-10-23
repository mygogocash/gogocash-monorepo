import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CustomerWithdrawMethodScreen } from "@mobile/screens/CustomerWithdrawMethodScreen";

// Render coverage for the withdrawal-methods screen — an AccountPageShell screen,
// mountable since the harness stubs react-native-safe-area-context (2c4be85).
// Mounts the screen (react-native -> react-native-web, happy-dom) and asserts the
// exact webWithdrawMethodPage fixture content. NOTE: the screen renders bank name +
// masked account in ONE <Text> with a "  ·  " separator and a NESTED <Text> for the
// account tail (screen lines 94-98), so getByText with an exact string fails on
// those — use substring matchers (`{ exact: false }`) for the split nodes.
//
// Wave B (cluster B3) per-screen UX adoption for the payout-method PICKER. This screen
// lists the saved methods (a static fixture const) + an "Add Methods" link + a back
// chevron; the add/edit FORM lives on /method/create (a different screen). So the
// foundations that fit are: the silent `navigate` haptic moment on the card tap (it only
// opens the edit page; it used to buzz), and a hitSlop on the icon-only back chevron (<44px) so its tap target
// reaches 44px. The remaining describe block reads the screen source to assert a
// behavior/source signal for each. KeyboardAwareScreen (no inputs here), success/error
// haptics (no save/validation here), Toast (no save confirmation here), and
// Skeleton/RefreshControl (renders a static const, not async-fetched data) are
// intentionally NOT adopted on this screen — see the agent NOTEs.
const withdrawMethodSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerWithdrawMethodScreen.tsx"),
  "utf8",
);
// The back chevron moved into the frame shared by all four Profile sub-pages, so its
// tap-target guarantee is read from there rather than from this screen.
const profileSubPageFrameSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/ProfileSubPageFrame.tsx"),
  "utf8",
);
describe("CustomerWithdrawMethodScreen (render)", () => {
  it("renders the heading and the add-methods control", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.getByText("My withdrawal methods")).toBeTruthy();
    expect(screen.getByText("Add Methods")).toBeTruthy();
  });

  /*
   * #1427 — Add Methods follows the cards it adds to.
   *
   * It used to share a row with the heading, so the page's primary action sat
   * above the list a member came to read, and on narrow screens it squeezed the
   * title. Asserted by DOCUMENT POSITION: `getByText("Add Methods")` passed in
   * the old placement too, so presence proves nothing here — only order does.
   */
  it("places Add Methods after the method cards, not beside the heading", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    const heading = screen.getByText("My withdrawal methods");
    const addButton = screen.getByText("Add Methods");
    const firstMethod = screen.getByText("Kasikorn Bank", { exact: false });

    // DOCUMENT_POSITION_FOLLOWING (4) — the node passed in comes later.
    expect(
      heading.compareDocumentPosition(addButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      firstMethod.compareDocumentPosition(addButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders both seeded payout methods' banks (text split by the ' · ' separator)", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.getByText("Kasikorn Bank", { exact: false })).toBeTruthy();
    expect(screen.getByText("Bangkok Bank", { exact: false })).toBeTruthy();
  });

  it("renders both masked account tails", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    // The card masks with bullets rather than asterisks (founder call 2026-08-14) — an
    // asterisk sits at the top of the line box, a bullet is centred. The stored value and
    // the shared `maskAccountNumber` still produce `****7890`; this is presentation only.
    expect(screen.getByText("•••• 7890")).toBeTruthy();
    expect(screen.getByText("•••• 3210")).toBeTruthy();
  });

  it("shows the account holder name on both methods", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    // Set in caps by the card, the way a card prints a holder's name.
    expect(screen.getAllByText("DEMO SHOPPER").length).toBe(2);
  });

  it("marks the default method with the [Default] badge", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.getByText("[Default]")).toBeTruthy();
  });

  it("mounts without throwing (AccountPageShell + safe-area stub resolve)", () => {
    expect(() => render(createElement(CustomerWithdrawMethodScreen))).not.toThrow();
  });
});

describe("CustomerWithdrawMethodScreen — dark mode method card surfaces (source signals)", () => {
  it("draws a ground built for the theme, never one light surface in both", () => {
    /*
     * This used to require `pickThemed` on four properties of a single card surface. The
     * card is now TWO designs rather than one surface tinted two ways (founder call
     * 2026-08-14), so the guard asserts the same thing about the new mechanism: the theme
     * is read, and each mode has its own ground. The failure it exists to catch is
     * unchanged — a light-only card shipped into dark mode.
     */
    const cardSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../components/PayoutMethodCard.tsx"),
      "utf8",
    );

    expect(cardSource).toContain("colors.isDark");
    expect(cardSource).toContain("ObsidianGround");
    expect(cardSource).toContain("PlatinumGround");
    // The screen no longer owns a card surface at all, so it cannot leak a light-only one.
    expect(withdrawMethodSource).not.toContain("methodCard:");
  });
});

describe("CustomerWithdrawMethodScreen — Wave B foundations adopted (source signals)", () => {
  it("opening a saved method names the silent navigate moment (navigation is silent, 2026-10-24)", () => {
    expect(withdrawMethodSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(withdrawMethodSource).not.toContain('from "@mobile/lib/haptics"');
    expect(withdrawMethodSource.match(/playHaptic\("navigate"\)/g)).toHaveLength(2);
  });

  it("gives the icon-only back chevron (<44px) a hitSlop so the tap target reaches 44px", () => {
    expect(profileSubPageFrameSource).toContain("hitSlop=");
  });

  it("still renders the seeded payout methods after wiring the select-haptic (regression)", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    // Two cards, each showing the holder name — proves the MotionPressable card tap
    // wiring did not break the list render.
    expect(screen.getAllByText("DEMO SHOPPER").length).toBe(2);
  });
});
