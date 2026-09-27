import type { AccountDataSource } from "@mobile/auth/routeGuard";

/**
 * #810 — what the app is allowed to claim about MyCashback.
 *
 * BACKGROUND
 * MyCashback money used to settle against a per-request phone/email match. That
 * is fixed on the API: `apps/api/src/user/mycashback-link.ts` is now the single
 * authority, money settles only against an explicitly persisted link
 * (`User.mycashback_linked_ids`), and an unlinked user resolves to nothing.
 *
 * New MyCashback linking closed permanently on 2 August 2026. Live builds must
 * not expose the claim wizard even when an old binary or deployment still has
 * the former client flag baked in.
 *
 * Fails CLOSED: fixtures render ONLY under the explicit `"fixtures"` data
 * source. Backend builds retain linked-account balance and withdrawal surfaces,
 * but never allow a new link.
 */
function isDesignFixtureBuild(accountDataSource: AccountDataSource): boolean {
  return accountDataSource === "fixtures";
}

/**
 * Screen-reader label for the wallet cashback summary in a live build.
 *
 * The design-parity label embeds the fixture total ("Total Cashback Available:
 * 3,180.24. Last Updated: 28 Mar 2026 07:00."). Sighted users see the live
 * metrics rendered inside the card; a screen-reader user was told the fixture.
 * The live label names the card and leaves the numbers to the card's own
 * (live) contents.
 */
export const LIVE_WALLET_SUMMARY_ACCESSIBILITY_LABEL = "Wallet — Cashback Summary";

/**
 * The MyCashback accounts the profile may display as linked.
 *
 * - fixtures → design-parity demo rows
 * - backend → only rows from GET /user/balance/me/mycashback (`liveAccounts`)
 * - anything else → []
 *
 * Never fall back to fixture rows on a live build (#810). Passing `liveAccounts`
 * empty (default) keeps the fail-closed "no link asserted" behaviour until the
 * balance endpoint answers.
 */
export function resolveLinkedMyCashbackAccounts<T>(
  accountDataSource: AccountDataSource,
  fixtureAccounts: ReadonlyArray<T>,
  liveAccounts: ReadonlyArray<T> = [],
): ReadonlyArray<T> {
  if (isDesignFixtureBuild(accountDataSource)) {
    return fixtureAccounts;
  }
  if (accountDataSource === "backend") {
    return liveAccounts;
  }
  return [];
}

/**
 * Whether `/withdraw/my-cashback` may render its hardcoded earnings figures.
 *
 * False in a live build. The three amounts have no request behind them, and
 * they sit one tap from the withdraw form — the exact place a fabricated
 * balance does damage.
 */
export function shouldRenderMyCashbackFixtureSummary(
  accountDataSource: AccountDataSource,
): boolean {
  return isDesignFixtureBuild(accountDataSource);
}

/**
 * Whether the MyCashback link wizard may run.
 *
 * - fixtures → mock OTP demo (no network)
 * - anything else → unavailable (new live linking closed 2 August 2026)
 */
export function isMyCashbackLinkFlowAvailable(
  accountDataSource: AccountDataSource,
): boolean {
  return isDesignFixtureBuild(accountDataSource);
}

/**
 * Default post-login landing when the callback is `/` (or missing).
 *
 * Returning users go home so app-open popup + browse can
 * mount immediately. Only newly created accounts (`is_new_user`) enter the
 * MyCashback link → payment-setup funnel.
 *
 * Live new users skip the retired link intro and continue to payment setup.
 * Fixture-only demos retain the link intro.
 *
 * Welcome & Get started (D6): when the market's `feature.welcome_v2` is live,
 * a new account lands on the single "You're in" screen instead. Payout setup
 * is offered there as optional and is required at first withdrawal, so it no
 * longer stands between a new member and their first shop. A callback (the
 * member's own intent, e.g. a Shop now) is resolved by the caller and always
 * wins over this default.
 */
export function resolveDefaultPostLoginPath(
  accountDataSource: AccountDataSource,
  isNewUser: boolean = false,
  options: { welcomeV2?: boolean } = {},
): "/" | "/link-mycashback" | "/method/create" | "/welcome" {
  if (!isNewUser) {
    return "/";
  }
  if (options.welcomeV2 === true) {
    return "/welcome";
  }
  return isMyCashbackLinkFlowAvailable(accountDataSource)
    ? "/link-mycashback"
    : "/method/create";
}

/** Wallet summary a11y label: the fixture string only in a fixtures build. */
export function resolveWalletSummaryAccessibilityLabel(
  accountDataSource: AccountDataSource,
  fixtureLabel: string,
): string {
  return isDesignFixtureBuild(accountDataSource)
    ? fixtureLabel
    : LIVE_WALLET_SUMMARY_ACCESSIBILITY_LABEL;
}

/**
 * #1119 — one-time home nudge toward MyCashBack Setup.
 *
 * Returning users (any login method) who never linked — or who skipped the
 * new-user funnel — only had a buried Profile block. Show the nudge when the
 * link flow is available, the user is signed in, they have zero linked
 * accounts, and they have not dismissed the banner.
 */
export function shouldShowMyCashbackSetupNudge(input: {
  signedIn: boolean;
  linkFlowAvailable: boolean;
  linkedAccountCount: number;
  dismissed: boolean;
}): boolean {
  if (!input.signedIn) return false;
  if (!input.linkFlowAvailable) return false;
  if (input.dismissed) return false;
  if (input.linkedAccountCount > 0) return false;
  return true;
}
