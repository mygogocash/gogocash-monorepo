import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// CustomerReferralScreen pulls in AccountPageShell -> CustomerDesktopHeader ->
// CustomerLocaleRegionControl -> i18n/LocaleProvider, which reaches expo-localization
// (-> expo-modules-core) and the native `expo` global that does not exist under
// happy-dom (`__DEV__ is not defined`). Device locale is not under test, so mock the
// module at the seam — the same pattern the wallet/shop-detail/auth/profile render
// tests use.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

// Wave B (B5 cluster) per-screen UX adoption for the REFERRAL screen (referral
// link + copy/share + invite activity). RENDER suite: it MOUNTS the screen
// (react-native -> react-native-web, happy-dom) to prove it still renders after
// the additive changes, AND reads the screen source to assert a behavior/source
// signal for each applied Wave A foundation.
//
// Applied here (mirroring the sibling B3 wallet / B4 shop-detail screens — all
// backed by useCustomerAccountResource with a real `/point/referral-list` backend
// endpoint + a `retry` refetch):
//   - Toast + success haptic on copy-referral-link, REUSING the existing translated
//     "Copied to clipboard" string (tc reverse-looks it up to the
//     walletTransactionsCopied catalog key -> Thai "คัดลอกแล้ว"), so no new copy.
//   - hitSlop on the icon-only social share buttons (44px is the parity target; the
//     hitSlop guarantees the tap target even where the visual box dips below 44px).
//   - RefreshControl pull-to-refresh on the content scroll area, wired to the
//     resource refetch (referralResource.retry), + a loadingSkeleton passed to the
//     shared CustomerAccountResourceState guard (central B-phase enhancement).
//   - numberOfLines Thai-truncation guards on overflow-prone labels.
// KeyboardAwareScreen is skipped: the referral screen has no text inputs.
const readMobileFile = (relativeToSrc: string) =>
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", relativeToSrc.replace(/^src\//, "")),
    "utf8",
  );
const referralSource = readMobileFile("src/screens/CustomerReferralScreen.tsx");

// Mount inside QueryClientProvider + ToastProvider: useCustomerAccountResource calls
// useQuery unconditionally (same as the wallet/offers screens), and the screen now
// consumes useToast() for copy confirmation — so both providers must wrap the screen,
// exactly as AppProviders supplies them in the real app. The default account data
// source is "fixtures", so the resource resolves to status "ready" and the screen
// renders the referral dashboard.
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

describe("CustomerReferralScreen (render)", () => {
  it("mounts the referral screen without throwing inside the providers", () => {
    expect(() => renderScreen()).not.toThrow();
  });

  it("renders the referral dashboard when the backend referral list is empty", () => {
    renderScreen();
    expect(screen.getByText("Refer & Earn")).toBeTruthy();
    expect(screen.queryByText("No referral activity yet")).toBeNull();
  });

  it("renders the Refer & Earn card heading + share section", () => {
    renderScreen();
    expect(screen.getByText("Refer & Earn")).toBeTruthy();
    expect(screen.getByText("Share your referral link")).toBeTruthy();
  });

  it("exposes the copy-referral-link control and the four social share buttons", () => {
    renderScreen();
    expect(screen.getByLabelText("Copy referral link")).toBeTruthy();
    expect(screen.getByLabelText("Facebook")).toBeTruthy();
    expect(screen.getByLabelText("LinkedIn")).toBeTruthy();
    expect(screen.getByLabelText("Instagram")).toBeTruthy();
    expect(screen.getByLabelText("X")).toBeTruthy();
  });

  it("renders the Invitation activity section", () => {
    renderScreen();
    expect(screen.getByText("Invitation")).toBeTruthy();
  });

  it("shows a production-domain invite link (not a dev localhost host)", () => {
    renderScreen();
    // The invite link now sits inline after the "invite link :" label on one line, so match a substring.
    // Mirrors the web's origin-based, …-truncated referral URL — not http://localhost:3001/...
    expect(screen.getByText(/gogocash\.co\/\?r…f86cd799439011/)).toBeTruthy();
    expect(screen.queryByText(/localhost/i)).toBeNull();
  });

  it("explore-shop cards > given the rail was removed > then the page ends on its FAQs", () => {
    renderScreen();
    /*
     * Founder call 2026-08-14: no explore rail on Referral.
     *
     * Founder feedback 2026-07-11 had replaced a referral-LOCAL clone (single-letter
     * monogram banner, heart beside the name, wrapping cashback caption) with the shared
     * section; that section is now gone from this page too. The anti-clone assertions stay,
     * because "no rail" must not be undone by someone hand-rolling one again.
     */
    expect(screen.queryByText("Explore other Shops")).toBeNull();
    expect(referralSource).not.toContain("exploreCardMonogram");
    expect(referralSource).not.toContain("favoritePageAddFavorite");
  });
});

describe("CustomerReferralScreen — Wave B foundations adopted (source signals)", () => {
  it("imports useToast and shows a copy-confirmation toast on copy", () => {
    expect(referralSource).toContain('from "@mobile/hooks/useToast"');
    expect(referralSource).toContain("useToast(");
    expect(referralSource).toContain(".show(");
  });

  it("reuses the existing translated 'Copied to clipboard' string for the toast (no new copy)", () => {
    // tc("Copied to clipboard") reverse-looks-up the walletTransactionsCopied catalog key,
    // which already has a Thai translation — so the toast localizes without a new string.
    expect(referralSource).toContain('tc("Copied to clipboard")');
  });

  it("fires the valueChanged tick on copy, not a success (haptic language, 2026-10-22)", () => {
    // A copy changes the clipboard; nothing was confirmed by a server.
    expect(referralSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(referralSource).toContain('playHaptic("valueCopied")');
    expect(referralSource).not.toContain("haptics.success(");
  });

  it("gives the icon-only copy/share buttons a hitSlop so the tap target reaches 44px", () => {
    expect(referralSource).toContain("hitSlop=");
  });

  it("adopts pull-to-refresh (RefreshControl wired to the resource refetch)", () => {
    // Pull-to-refresh is the frame's control now, wired to the same refetch — the page
    // fetches referral activity, so losing it would strand a member on stale rows.
    expect(referralSource).toMatch(/onRefresh=\{referralResource\.retry\}/);
  });

  it("does not replace the whole page when referral activity is empty", () => {
    expect(referralSource).toContain("isReferralResourceBlocking");
    expect(referralSource).toContain('referralResource.status === "empty"');
    // #1864: the in-table empty state is the shared CustomerRouteState, mounted
    // embedded so the link card and stats above the table stay up.
    expect(referralSource).toContain("<CustomerRouteState");
    expect(referralSource).toContain("showEmptyInvites");
    expect(referralSource).not.toContain('emptyTitle={tc("No referral activity yet")');
  });

  it("empty invites copy > given tc's English-value lookup > then no raw catalog keys leak", () => {
    // Field bug 2026-07-11: the empty table rendered the literal strings
    // "referralEmptyInvitesTitle/Subtitle" — tc() translates English VALUES
    // via the reverse index, not catalog keys.
    expect(referralSource).not.toContain('tc("referralEmptyInvitesTitle")');
    expect(referralSource).not.toContain('tc("referralEmptyInvitesSubtitle")');
    expect(referralSource).toContain("It's been a while since your last invite.");
    expect(referralSource).toContain("Share with friends and earn rewards together!");
  });

  it("explore shops > given the shared section > then the local mock shops are gone", () => {
    // The referral-only fake shops (Orbit Airways et al.) rendered a bespoke
    // card no other screen used; the shared section shows the real promo
    // fixture / live catalog instead.
    expect(referralSource).not.toContain("Orbit Airways");
    expect(referralSource).not.toContain("exploreCardMonogram");
  });

  it("invitation tabs > given three labels on a phone > then the SELECTED one is never clipped", () => {
    /*
     * Founder feedback 2026-07-11 was "All Invitatio…"/"Created Ac…" truncated at bold
     * weight, fixed then by wrapping to a second line.
     *
     * Founder call 2026-08-14 replaced this strip with the shared `CustomerSectionTabs`
     * (Quest's design), which is single-line and clips with an ellipsis. Both halves of the
     * original complaint are still answered — the weight is normal, and the tab the member
     * is READING always shows its full name, because the selected segment refuses to shrink
     * while the others give up width. Measured at 375pt: the selected label fits; the two
     * unselected ones lose about one character each.
     *
     * The guarantee therefore moved rather than lapsed, and lives in the shared component.
     */
    const tabs = readMobileFile("src/components/CustomerSectionTabs.tsx");

    expect(tabs).toContain("tabSegmentKeepsLabel");
    expect(tabs).toMatch(/selected \? styles\.tabSegmentKeepsLabel : styles\.tabSegmentAbsorbs/);
    expect(tabs).toMatch(/tabText:[\s\S]*?fontWeight: "400"/);
    // Clipped visually, still spoken in full.
    expect(tabs).toContain("accessibilityLabel={item.label}");
  });

  it("passes a loadingSkeleton to the shared resource state guard", () => {
    expect(referralSource).toContain("loadingSkeleton=");
  });

  it("uses a white surface — the blue shell/surface was recolored to white", () => {
    // The shell itself is now ProfileSubPageFrame's sheet; what this test guards is that the
    // old BLUE surface never returns, and that assertion is unchanged by the move.
    expect(referralSource).toContain("<ProfileSubPageFrame");
    expect(referralSource).not.toContain("referralBlueShell");
    expect(referralSource).not.toContain('backgroundColor: "#DCEEFF"');
  });

  it("premium pass: real brand icons, numbered step cards, reward callout, code chip + copied state", () => {
    // Real brand SVGs replace the f/in/◎/X text glyphs.
    expect(referralSource).toContain("SocialBrandIcons");
    expect(referralSource).toContain("FacebookBrandIcon");
    // How-it-works renders as numbered cards (the flat banner image is gone).
    expect(referralSource).toContain("stepCard");
    expect(referralSource).not.toContain("referralStepBannerImage");
    expect(referralSource).not.toContain("stepsBannerImage");
    // Reward callout + referral code chip + copy "Copied!" micro-interaction.
    expect(referralSource).toContain("rewardPill");
    expect(referralSource).toContain("referralCode");
    expect(referralSource).toContain("copiedTarget");
  });

  it("invitation tabs are interactive (state-driven) + filter the table, with the focus ring suppressed", () => {
    // Tabs switch via state (not hardcoded index 0) and filter the rows by category, like the web.
    expect(referralSource).toContain("onValueChange");
    expect(referralSource).toContain("setActiveTab");
    expect(referralSource).toContain("REFERRAL_INVITE_ROWS");
    expect(referralSource).toContain('accountDataSource === "fixtures"');
    expect(referralSource).toContain("REFERRAL_TAB_CATEGORIES");
    // The orange browser focus ring is suppressed on the tab buttons (web parity:
    // outline-none). It moved into the shared control with the strip itself.
    expect(readMobileFile("src/components/CustomerSectionTabs.tsx")).toContain(
      'outlineColor: "transparent"',
    );
    // No longer hardcoded to the first tab.
    expect(referralSource).not.toContain("selected: index === 0");
  });
});

/**
 * Page ordering, owner call 2026-09-10.
 *
 * The page explained itself twice — two reward cards near the top and a
 * step-by-step block near the bottom — with the share control and the invite
 * activity sandwiched between them. On a phone that pushed the share link, which
 * is the page's entire job, off the first screen, and the invitation list two
 * screens further down.
 *
 * Every major referral programme converges on the same shape: a one-line promise,
 * the share control, then your progress; detail below, available and optional.
 * The reward detail is now behind a disclosure rather than deleted — the numbers
 * and the rules still matter, they just do not have to be read again on every
 * visit.
 */
describe("referral page ordering > the reward detail is optional, not mandatory", () => {
  const mount = () =>
    render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          ToastProvider,
          null,
          createElement(
            FavoriteBrandsProvider,
            null,
            createElement(CustomerReferralScreen),
          ),
        ),
      ),
    );

  it("keeps the one-line promise visible without opening anything", () => {
    mount();
    expect(
      screen.getByText(/Two ways to earn when a friend joins you\./i),
    ).toBeTruthy();
  });

  it("does not show the reward detail until it is asked for", () => {
    mount();
    // The cash card's body carries the full rule. Present on the page at rest
    // means the share control has been pushed down for copy nobody asked to read.
    expect(screen.queryByText(/Their own cashback is untouched/i)).toBeNull();
  });

  it("leads each reward with its number, not a sentence", () => {
    mount();
    // The figure is why anyone shares. It used to be the third line of a
    // paragraph; it is now the first thing on the row.
    // 15%: the review fixture tracks REFERRAL_BONUS_DEFAULT_PERCENT, so this
    // screen never shows a reviewer a rate the engine would not pay.
    expect(screen.getByText("15%")).toBeTruthy();
    expect(screen.getByText("200")).toBeTruthy();
  });

  it("gives every reward row its own control, correctly announced", () => {
    mount();
    const toggles = screen.getAllByRole("button", { name: /View more/i });
    expect(toggles.length).toBeGreaterThan(0);
    for (const toggle of toggles) {
      // A screen-reader user has to be able to tell open from closed. The FAQ
      // accordion needed BOTH accessibilityState and an explicit aria-expanded —
      // accessibilityState alone leaves the web attribute unset.
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    }
  });
});
