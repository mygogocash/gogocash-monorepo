import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// CustomerWalletScreen pulls in AccountPageShell -> CustomerDesktopHeader ->
// CustomerLocaleRegionControl -> i18n/LocaleProvider, which reaches expo-localization
// (-> expo-modules-core) and the native `expo` global that does not exist under
// happy-dom (`__DEV__ is not defined`). Device locale is not under test, so mock the
// module at the seam — the same pattern customer-auth/customer-profile render tests use.
// (No @mobile/observability mock needed: the wallet screen does not import Sentry.)
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

// Wave B (B3) per-screen UX adoption for the cashback WALLET dashboard. RENDER suite:
// it MOUNTS the screen (react-native -> react-native-web, happy-dom) to prove the
// dashboard still renders after the additive changes, AND reads the screen source to
// assert a behavior/source signal for each applied Wave A foundation. Applied here:
// pull-to-refresh (the AccountPageShell outer scroller, wired to every wallet
// resource) + a hitSlop on the sub-44px back chevron + WalletSkeleton on the loading
// state. The non-ready guard delegates to the shared CustomerAccountResourceState,
// which now accepts an opt-in `loadingSkeleton` prop (central B3 enhancement) — the
// wallet passes <WalletSkeleton /> so loading shows a content-shaped placeholder
// instead of the generic spinner. KeyboardAwareScreen is skipped: no text inputs.
const walletSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerWalletScreen.tsx"),
  "utf8"
);
const sectionTabsSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/CustomerSectionTabs.tsx"),
  "utf8",
);
// The search + Date Range + Status toolbar, shared with the Missing Orders claim list
// since 2026-08-14.
const filterBarSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/ListFilterBar.tsx"),
  "utf8",
);

/** Read any file under apps/app/src, for the cross-file #1419 guards below. */
const readMobileFile = (relativePath: string) =>
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", relativePath.replace(/^src\//, "")),
    "utf8"
  );

// Mount inside QueryClientProvider: useCustomerAccountResource calls useQuery
// unconditionally (same as the profile/offers screens). The default account data
// source is "fixtures", so the resource resolves to status "ready" and the screen
// renders its dashboard (inside the RefreshControl-bearing account shell) rather
// than delegating to the shared resource state.
function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, null, createElement(CustomerWalletScreen)),
    ),
  );
}

describe("CustomerWalletScreen (render)", () => {
  it("mounts the wallet dashboard without throwing inside a QueryClientProvider", () => {
    expect(() => renderScreen()).not.toThrow();
  });

  it("exposes a locale-invariant wallet-dashboard testID (Maestro anchor that empty-state / login redirect lack)", () => {
    // The authenticated dashboard is the only branch that renders WalletCashbackSummary.
    // Maestro flows must key on this structural id, not the word "Wallet" (which also shows
    // on the empty-state screen and on the /wallet->/login "Connect Wallet" redirect).
    renderScreen();
    expect(screen.getByTestId("wallet-dashboard")).toBeTruthy();
    expect(screen.getByTestId("wallet-redeem-coupon")).toBeTruthy();
  });

  it("renders the cashback summary header + the transactions area", () => {
    renderScreen();
    // The screen header title appears (WalletHeader + AccountPageShell title both use it).
    expect(screen.getAllByText("My Wallet").length).toBeGreaterThan(0);
    // The transactions area now mounts with mock rows on the default "All" tab — a row brand
    // proves it mounted (the empty-state copy still lives in source for the filtered-to-zero case).
    expect(screen.getByText("Glow Theory")).toBeTruthy();
  });

  // #1347 renamed every summary label, and the card derived its testID by
  // comparing against the OLD label — so `wallet-metric-mycashback` stopped
  // being emitted and e2e/wallet-layout.spec.ts went red. Nothing in the gated
  // suites noticed, because these anchors were only ever read by Playwright,
  // which the pre-push hook does not run. They are asserted here now.
  it("phone > emits the MyCashback anchor, and no GoGoCash card to anchor", () => {
    // Founder call 2026-08-13: on a phone the summary drops the GoGoCash row, because
    // the hero directly above reads the same metric. So there is no card to carry that
    // anchor here — DESKTOP still renders it, along with the Withdraw CTA that hangs
    // off it (apps/app/e2e/wallet-layout.spec.ts covers that half at a desktop width,
    // which this happy-dom render cannot reach).
    //
    // MyCashback is unaffected: it is a second withdrawable balance the hero does not
    // include, so it stays — now full-width beneath the two-by-two.
    renderScreen();

    expect(screen.getByTestId("wallet-metric-mycashback")).toBeTruthy();
    expect(screen.queryByTestId("wallet-metric-gogocash")).toBeNull();
  });

  it("phone MyCashback > then the amount stays inside its plain cell, not the coupon link", () => {
    renderScreen();
    const cell = screen.getByTestId("wallet-metric-mycashback");
    const coupon = screen.getByTestId("wallet-redeem-coupon");

    expect(cell.textContent).toMatch(/MyCashback/);
    expect(cell.textContent).toMatch(/THB/);
    expect(cell.textContent).not.toMatch(/Redeem coupon/);
    expect(cell.contains(coupon)).toBe(false);
  });

  it("renders the Wallet reference card with username, masked user ID, and copy action", () => {
    renderScreen();

    expect(screen.getByText("Mock User")).toBeTruthy();
    expect(screen.getByText("***0001")).toBeTruthy();
    expect(screen.getByLabelText("Copy User ID")).toBeTruthy();
    expect(screen.queryByText("mock-user-0001")).toBeNull();
  });

  it("copies the real user ID while leaving the masked value visible", async () => {
    const originalClipboard = globalThis.navigator.clipboard;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      renderScreen();
      fireEvent.click(screen.getByLabelText("Copy User ID"));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith("mock-user-0001");
      });
      expect(screen.getByText("***0001")).toBeTruthy();
      expect(screen.queryByText("mock-user-0001")).toBeNull();
    } finally {
      Object.defineProperty(globalThis.navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it("help icon toggles an explanation panel for the four cashback metrics", () => {
    // The "?" on the Cashback Summary card was a bare icon — tapping it did
    // nothing (bug report 2026-07-10). It now toggles a help panel matching the
    // #1158 metric rows (total / GGC withdrawable / MCB withdrawable / withdrawn).
    renderScreen();
    const helpButton = screen.getByLabelText(
      "Explain total, withdrawable, and withdrawn cashback",
    );
    expect(screen.queryByText(/Total accumulated cashback from all confirmed/)).toBeNull();
    fireEvent.click(helpButton);
    expect(
      screen.getByText(/Total accumulated cashback from all confirmed transactions/),
    ).toBeTruthy();
    expect(screen.getByText(/GoGoCash balance you can withdraw now/)).toBeTruthy();
    expect(
      screen.getByText(/Linked MyCashback balance you can withdraw with the toggle/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Cashback you've already withdrawn to your wallet or bank/),
    ).toBeTruthy();
    fireEvent.click(helpButton);
    expect(screen.queryByText(/Total accumulated cashback from all confirmed/)).toBeNull();
  });

  it("tabs are functional: switching to Earning filters out withdraw rows", () => {
    renderScreen();
    // The destination moved out of the headline into its own line, so a
    // withdraw row is identified by that line rather than by "Withdraw to X".
    expect(screen.getByText("PromptPay · ***5678")).toBeTruthy();
    // Activate the Earning tab → withdraw rows are filtered out, earn rows remain.
    fireEvent.click(screen.getByText("Earning Transactions"));
    expect(screen.queryByText("PromptPay · ***5678")).toBeNull();
    expect(screen.getByText("Glow Theory")).toBeTruthy();
    // Switch to Withdraw → only withdraw rows; the earn row is gone.
    fireEvent.click(screen.getByText("Withdraw Transactions"));
    expect(screen.getByText("PromptPay · ***5678")).toBeTruthy();
    expect(screen.queryByText("Glow Theory")).toBeNull();
  });

  it("search filters the rows by substring", () => {
    renderScreen();
    expect(screen.getByText("Glow Theory")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "Bloom" } });
    expect(screen.getByText("Bloom & Beam")).toBeTruthy();
    expect(screen.queryByText("Glow Theory")).toBeNull();
  });

  it("status filter dropdown: opening it and picking a status filters the rows", () => {
    renderScreen();
    // A pending row is visible on All.
    expect(screen.getByText("Orbit Airways")).toBeTruthy();
    // Open the Status dropdown, then choose "Success" from the menu options.
    fireEvent.click(screen.getByText("Status"));
    fireEvent.click(screen.getByRole("button", { name: "Success" }));
    // Pending rows drop; success rows remain.
    expect(screen.getByText("Glow Theory")).toBeTruthy();
    expect(screen.queryByText("Orbit Airways")).toBeNull();
  });

  it("date range dropdown: a stale window matches nothing and offers Clear filters (UX-02-AC04)", () => {
    // Replaced contract: the window used to anchor on the newest row, so the
    // newest fixture always survived "Last 7 days". UX-02 anchors it on the
    // calendar clock instead — fixture history is months old, so the window
    // must match nothing (not recenter) and offer a Clear filters recovery.
    renderScreen();
    // Quick Cart is the oldest row (Jan 28) — visible on All time.
    expect(screen.getByText("Quick Cart")).toBeTruthy();
    // Open the Date Range dropdown, then choose "Last 7 days".
    fireEvent.click(screen.getByText("Date Range"));
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    // Even the newest row (Glow Theory) is outside the calendar window.
    expect(screen.queryByText("Quick Cart")).toBeNull();
    expect(screen.queryByText("Glow Theory")).toBeNull();
    expect(screen.getByText("No transactions match")).toBeTruthy();
    expect(screen.getByText("Clear filters")).toBeTruthy();
  });

  it("shows the no-results state — not the zero-state — when filters match no rows", () => {
    // #1864 replaced this test's old contract: a filtered-to-empty list used to
    // show the zero-state invite ("It's been a while since your last wallet
    // visit."), which is a lie to a member with transactions and a typo. The
    // shared CustomerRouteState now answers with no-results copy instead.
    renderScreen();
    fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "zzz-no-match" } });
    expect(screen.queryByText("Glow Theory")).toBeNull();
    expect(screen.getByText("No transactions match")).toBeTruthy();
    expect(
      screen.queryByText("It's been a while since your last wallet visit."),
    ).toBeNull();
  });
});

describe("CustomerWalletScreen — Wave B foundations adopted (source signals)", () => {
  it("adds one outer pull-to-refresh owner that waits for all Wallet data", () => {
    expect(walletSource).not.toContain("<RefreshControl");
    expect(walletSource).toContain("onRefresh={refreshWallet}");
    expect(walletSource).toContain("profileResource.retry()");
    expect(walletSource).toContain("walletResource.retry()");
    expect(walletSource).toContain("txResource.retry()");
  });

  // #1226 — the summary cards were laid out from the VIEWPORT breakpoint
  // (`compact={!isDesktop}`) while the real constraint is the account shell's
  // right pane, so desktop got the widest label type at ~115px per card and RNW
  // broke the labels mid-word ("Withdrawa / ble — …").
  it("MyCashback full cell > does not inherit the two-by-two flex collapse", () => {
    const fullCellBlock =
      walletSource.match(/ {2}phoneMetricCellFull: \{[\s\S]*?\n {2}\},/)?.[0] ??
      "";
    expect(fullCellBlock).toContain('width: "100%"');
    expect(fullCellBlock).toContain('alignSelf: "stretch"');
    expect(fullCellBlock).toContain("flexGrow: 0");
    expect(fullCellBlock).toContain('flexBasis: "auto"');
    expect(fullCellBlock).toContain('flexDirection: "column"');
  });

  it("sizes the metric row from the measured container, not the viewport breakpoint", () => {
    expect(walletSource).toContain("onLayout=");
    expect(walletSource).toContain("walletMetricRowIsCramped(");
    expect(walletSource).toContain("WALLET_METRIC_MIN_CARD_WIDTH");
    // The cards must carry a width floor so flex:1 can never squeeze them under it.
    const metricCardBlock =
      walletSource.match(/ {2}metricCard: \{[\s\S]*?\n {2}\}/)?.[0] ?? "";
    expect(metricCardBlock).toContain("minWidth: WALLET_METRIC_MIN_CARD_WIDTH");
  });

  it("keeps the row Withdraw CTA only as a desktop fallback when the hero is absent", () => {
    // Mobile renders AccountWalletHeroCard, so a second action inside the first
    // metric row is the #1419 duplicate. Desktop deliberately omits that hero,
    // so the row action remains the in-content route to /withdraw.
    expect(walletSource).toContain('<Link asChild href="/withdraw">');
    expect(walletSource).toContain("showWithdrawCta");
    expect(walletSource).toContain("showWithdrawAction={isDesktop}");
    expect(walletSource).toContain("showWithdrawAction &&");
    // Gate on the unformatted figure. `amount` is locale formatted, so comparing
    // it against "0.00" would break under Thai digits and grouping separators.
    expect(walletSource).toContain("metric.amountTHB === undefined || metric.amountTHB > 0");
    expect(walletSource).not.toMatch(/metric\.amount\s*!==\s*"0\.00"/);
  });

  it("gives the icon-only back chevron a hitSlop so the tap target reaches 44px", () => {
    // The back-chevron MotionPressable is only 34x40px (styles.backButton);
    // hitSlop expands the tappable area to a comfortable >=44px touch target.
    expect(walletSource).toContain("hitSlop=");
  });

  /*
   * REMOVED with the wallet's adoption of the locked sub-page layout: this pinned a
   * hover treatment on a 34x40 icon-only back control that no longer exists.
   *
   * The defect it guarded — MotionPressable's default hoverLift painting a rectangular
   * tint on a small icon box — cannot recur on the replacement: ProfileSubPageFrame's
   * back row is a plain `Pressable` (no MotionPressable, so no hoverLift at all), it is
   * a full-width row rather than an icon box, and it is not rendered on desktop, where
   * hover applies. `wallet-subpage-frame` asserts the old control and its styles are
   * gone; `profile-subpage-frame` owns the replacement.
   */

  it("renders an in-shell wallet skeleton while the backend resource is loading", () => {
    expect(walletSource).toContain("walletShellWhileLoading");
    expect(walletSource).toContain('walletResource.status === "loading"');
    expect(walletSource).toContain("AccountPageShell");
    expect(walletSource).toContain("<WalletSkeleton />");
  });

  it("holds the cashback summary until list-check is ready in backend mode (#1196)", () => {
    // Total Accumulated / Withdrawn come from list-check. Rendering them from
    // /withdraw/check alone caused the navigate-away reload amount flip.
    expect(walletSource).toContain("isWalletSummaryShellBlocking");
    expect(walletSource).toContain("walletSummaryGate");
  });

  it("passes WalletSkeleton to the shared resource state's opt-in loadingSkeleton for blocking states", () => {
    // Loading/error/offline/disabled still delegate to CustomerAccountResourceState (owned
    // centrally), but that shared component accepts an opt-in loadingSkeleton prop (B3
    // enhancement). The wallet hands it <WalletSkeleton /> so the loading state renders a
    // content-shaped placeholder instead of the generic spinner.
    expect(walletSource).toContain("CustomerAccountResourceState");
    expect(walletSource).toContain("isWalletResourceBlocking");
    expect(walletSource).toContain("WalletSkeleton");
    expect(walletSource).toContain("loadingSkeleton={<WalletSkeleton");
  });

  it("does not replace the whole page when the wallet conversion list is empty", () => {
    expect(walletSource).toContain("isWalletResourceBlocking");
    expect(walletSource).not.toContain('emptyTitle={tc("No wallet activity yet")');
    expect(walletSource).not.toContain(
      'emptyBody={tc("Your cashback wallet does not have any backend activity yet.")}',
    );
  });

  /*
   * #1419 — lifetime cashback is no longer featured.
   *
   * It was the only filled card, with a large icon, a big number and a
   * "Confirmed earnings" badge, while the withdrawable balance sat in a plain
   * grey row below it. That gave the most visual weight to a historical total
   * the member cannot act on. Every amount shares one pattern now, so emphasis
   * belongs to the wallet card and its Withdraw button.
   *
   * `primary` survives as fixture metadata, but neither row styling nor the hero
   * money identity depends on it.
   */
  it("renders every amount with one pattern, with no featured lifetime card", () => {
    const metricCardBlock = walletSource.slice(
      walletSource.indexOf("function WalletMetricCard"),
      walletSource.indexOf("function FilterPill"),
    );
    expect(walletSource).not.toContain("featuredMetric");
    expect(walletSource).toContain("secondaryMetrics");
    expect(metricCardBlock).toContain("metricAmountRow");
    expect(metricCardBlock).not.toContain("metricAmountWrap");
    expect(walletSource).toContain("walletMetricRow");
    expect(walletSource).toMatch(/metricAmountRow:[\s\S]*justifyContent: "flex-end"/);
    expect(walletSource).toMatch(/metricAmountRow:[\s\S]*marginTop: "auto"/);
    expect(walletSource).toMatch(/metricAmountRow:[\s\S]*width: "100%"/);
  });

  /*
   * The assertions above are all SOURCE greps, and every one of them passed
   * while lifetime cashback was still the only tinted card on the page:
   * `metric.primary` applied `metricCardPrimary` (a #F0FBF8 surface and a green
   * border) and `metricIconPrimary` (a filled dark-green icon chip). "One
   * pattern" was checked everywhere except the flag that broke it.
   *
   * This one RENDERS instead. It compares the painted surface of the lifetime
   * row against a structurally identical plain row, so a tint on one of them
   * fails regardless of which style name carries it.
   */
  const cardSurfaceFor = (label: string): HTMLElement => {
    let node: HTMLElement | null = screen.getByText(label).parentElement;
    while (node && !/r-backgroundColor-/.test(node.className ?? "")) {
      node = node.parentElement;
    }
    if (!node) throw new Error(`no painted card surface found for "${label}"`);
    return node;
  };
  const backgroundClassOf = (element: HTMLElement) =>
    (element.className.match(/r-backgroundColor-\S+/) ?? ["<none>"])[0];

  /*
   * #1455's surviving guarantee: neither lifetime figure is singled out with a tint of
   * its own. `totalEarned` once carried a `primary` flag that painted it a different
   * surface from its neighbours, which read as importance it did not have.
   *
   * Narrowed from "the same surface as every other plain row" on 2026-08-13: the phone
   * layout now draws the lifetime PAIR on a deliberately different (dashed, unfilled)
   * cell from the live Pending/Rejected pair, which is how "all time" separates from
   * "still moving" without a heading. The two lifetime cells matching each other is the
   * part that still holds — and the part that catches the tint coming back.
   */
  it("paints the two lifetime cells on one surface, neither singled out", () => {
    renderScreen();

    expect(backgroundClassOf(cardSurfaceFor("Total earned"))).toBe(
      backgroundClassOf(cardSurfaceFor("Total withdrawn")),
    );
  });

  /*
   * The hero label says "Total Cashback Available", so it must carry the amount
   * the member can actually withdraw — not the lifetime primary metric. The
   * selector is stable identity, never list order or display copy.
   */
  it("sources the hero headline from the withdrawable GoGoCash metric", () => {
    expect(walletSource).toContain("resolveWalletHeroMoney");
    const identity = readMobileFile("src/account/walletIdentity.ts");
    expect(identity).toContain(
      'metric.metricId === "gogocashWithdrawable"',
    );
    expect(identity).not.toMatch(/metrics\.find\(\(metric\) => metric\.primary\)/);
  });

  /*
   * Order is the member's priority: what you can withdraw first, history last.
   * Presentation-only — `metricId` keys the live wiring — but it is the fix, so
   * it is pinned.
   */
  it("orders the amount list by what the member can act on", () => {
    const parity = readMobileFile("src/design/webDesignParity.ts");
    const summary = parity.slice(
      parity.indexOf("export const webWalletCashbackSummary"),
      parity.indexOf("export const webWalletSummaryMetrics"),
    );
    const ids = [...summary.matchAll(/metricId: "(\w+)"/g)].map((m) => m[1]);
    expect(ids).toEqual([
      "gogocashWithdrawable",
      "pending",
      "rejected",
      "myCashback",
      "totalEarned",
      "totalWithdrawn",
    ]);
  });

  /*
   * #2624 — MyCashback is shown only after registration is proven (`=== true`).
   * A 0.00 row for a product the member never signed up for is noise. Driven by
   * the API's registration response, never by the amount: the balance cannot tell
   * "not linked" from "linked and empty", and an unknown read (`null`) hides the
   * relationship until the backend proves registration.
   */
  it("hides the MyCashback row until the backend proves registration", () => {
    expect(walletSource).toContain("useMyCashbackAccountLinked");
    expect(walletSource).toContain(
      'metric.metricId !== "myCashback" || myCashbackLinked === true',
    );
    expect(walletSource).not.toMatch(
      /phoneMetricCellLinked|phoneMetricLabelLinked|phoneMetricValueLinked/,
    );
  });

  it("stacks cashback metrics one per row on mobile with an inline right-aligned amount", () => {
    // Mobile (compact) previously squeezed the three metric cards into one
    // 3-column row — Thai labels wrapped to two lines and the amounts clipped
    // ("0…" THB at 400px). Compact now stacks the cards vertically; each card
    // is a single row of icon → label → amount, so amounts always fit. Desktop
    // keeps the side-by-side row.
    // #1226 — the flag is now `useCompact`: the incoming `compact` prop OR a
    // measured container too narrow to seat the cards. Same contract (compact
    // stacks, roomy rows), one more way to reach it.
    expect(walletSource).toMatch(
      /useCompact \? styles\.walletMetricColumn : styles\.walletMetricRow/,
    );
    expect(walletSource).toMatch(/const useCompact =\s*\n?\s*compact \|\| walletMetricRowIsCramped/);
    expect(walletSource).toMatch(/walletMetricColumn:[\s\S]*?flexDirection: "column"/);
    expect(walletSource).toMatch(/metricCompactContent:[\s\S]*?flexDirection: "row"/);
    expect(walletSource).toMatch(/metricAmountRowCompact:[\s\S]*?marginLeft: "auto"/);
    // The compact card must not reuse the bottom-anchored amount row (marginTop:
    // "auto" + width 100% belong to the desktop stacked card only).
    expect(walletSource).toContain("styles.metricAmountRowCompact");
    expect(walletSource).toContain("styles.metricAmountRowFeatured");
    // `flex: 1` equalizes widths in the roomy row, but equalizes heights in the
    // compact column and makes the taller Withdraw CTA overflow its card.
    expect(walletSource).toContain(
      "!featured && !compact ? styles.metricCardRowItem : null",
    );
    // Row hierarchy: the label reads normal-weight; only the amount + currency
    // stay bold (design feedback 2026-07-10). Desktop labels keep their 700.
    expect(walletSource).toMatch(/metricLabelCompact:[\s\S]*?fontWeight: "400"/);
  });

  it("transaction status pill labels read normal weight", () => {
    // Design feedback 2026-07-10: สำเร็จ / รอดำเนินการ pills carried a 600
    // weight that competed with the amounts; the pill's tinted background
    // already provides the emphasis.
    // The pill moved into the shared StatusPill on 2026-08-14 (the claim rows reuse it),
    // so the weight is asserted where it now lives. The guarantee is unchanged.
    const pillSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../components/StatusPill.tsx"
      ),
      "utf8"
    );

    expect(pillSource).toMatch(/text: \{[\s\S]*?fontWeight: "400"/);
  });

  it("transaction tab labels read normal weight — the underline carries the emphasis", () => {
    // Design feedback 2026-07-10, same treatment as the quest tab strip.
    // Block-scoped ([^}]*) so the assertion cannot skip into a later style.
    expect(sectionTabsSource).toMatch(/tabText: \{[^}]*fontWeight: "400"/);
  });

  it("keeps the support title on one line so the Thai label cannot wrap", () => {
    // The original bug: at phone width the desktop-sized card (48px badge, 18px
    // bold title, 16px gaps) squeezed the Thai title "ติดต่อฝ่ายสนับสนุน" onto
    // two lines, and the fix was a mobile-only compact variant of that card.
    //
    // #1343 replaced the card with the shared ContactSupportSection: one
    // full-width row, a 20px icon instead of a 48px badge, and a 14px title
    // pinned to a single line. The wrap is prevented by construction now, at
    // every width, so there is no compact variant to assert.
    const supportSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../components/ContactSupportSection.tsx"
      ),
      "utf8"
    );
    const cardSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../components/ShortcutCard.tsx"
      ),
      "utf8"
    );

    expect(walletSource).toContain("ContactSupportSection");
    expect(walletSource).not.toContain("WalletSupportBanner");
    // 2026-08-14: the row became the shortcut card, which draws its copy as svg text.
    // Svg text is a single line by construction — it cannot wrap at any width — and the
    // card shrinks a long accent to fit rather than letting it run. So the guarantee is
    // stronger than the `numberOfLines` it replaced, and asserted where it now lives.
    expect(supportSource).toContain("<ShortcutCard");
    expect(cardSource).toContain("ACCENT_MAX_WIDTH");
  });

  it("has state-driven transaction tabs + mock rows (all cases) + working Search/Status/Date filters", () => {
    // Tabs switch via state (not hardcoded index 0) and filter the mock rows by kind.
    expect(walletSource).toContain("setActiveTab");
    expect(walletSource).not.toContain("index === 0 ? styles.tabButtonActive");
    expect(walletSource).toContain("WALLET_TX_ROWS");
    // Mock covers earning + withdraw × success / pending / failed.
    expect(walletSource).toContain('kind: "withdraw"');
    expect(walletSource).toContain('status: "pending"');
    expect(walletSource).toContain('status: "failed"');
    // Working Search + Status + Date Range filters. The controls themselves moved into
    // the shared `ListFilterBar` on 2026-08-14 (the claim list uses the same toolbar), so
    // the TextInput is asserted where it now lives; what the WALLET still owns is the
    // state each control writes, which is the half that filters these rows.
    expect(walletSource).toContain("<ListFilterBar");
    expect(filterBarSource).toContain("TextInput");
    expect(walletSource).toContain("setSearch");
    expect(walletSource).toContain("setStatusFilter");
    expect(walletSource).toContain("setDateDays");
    // Tab focus ring suppressed (web parity: outline-none).
    expect(walletSource).toContain('outlineColor: "transparent"');
    // Empty-state copy stays in source for the filtered-to-zero case.
    expect(walletSource).toContain("webWalletEmptyState.title");
  });

  it("wires the transaction list to REAL backend data (list-check), mock only as fixtures fallback", () => {
    // Backend mode must render the customer's actual earnings + withdrawals, not
    // the demo rows. The screen fetches the walletTransactions resource and maps
    // the /withdraw/list-check payload; WALLET_TX_ROWS is now only the fixtureData.
    expect(walletSource).toContain('resourceId: "walletTransactions"');
    expect(walletSource).toContain("mapListCheckToWalletTxRows");
    // The transactions list consumes mapped rows via a prop (not the module-level mock).
    expect(walletSource).toContain("rows={txRows}");
    expect(walletSource).toContain("fixtureData: WALLET_TX_ROWS");
    // #964/#1196 — list-check load/error blocks the summary shell (not empty illustration).
    expect(walletSource).toContain('resourceLabel={blockingWallet ? "wallet" : "wallet transactions"}');
  });

  // #1340 — pagination must be conditional. The fixture set is well under one
  // page, so mounting proves the control stays out of the way for the common
  // case (a shopper with a short history) instead of rendering a dead
  // "Page 1 / 1" toolbar under every list.
  it("wallet transactions > given fewer rows than one page > then no pagination toolbar is rendered", () => {
    renderScreen();

    expect(screen.queryByLabelText("Next page")).toBeNull();
    expect(screen.queryByLabelText("Previous page")).toBeNull();
  });
});
