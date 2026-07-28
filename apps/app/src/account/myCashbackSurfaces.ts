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
 * #957 — the post-login link wizard is wired to
 * `POST /user/mycashback/claim/*` when BOTH gates are on:
 *   - API: `MYCASHBACK_CLAIM_ENABLED=true` (ops; legacy withdraw adjudication)
 *   - App: `EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED=true` (build-time mirror)
 * Until then a live build must not funnel users into a fillable form that only
 * shows "This sign-in method is not available yet."
 *
 * Fails CLOSED: fixtures render ONLY under the explicit `"fixtures"` data
 * source. Claim-enabled live linking requires the explicit client env string
 * `true` — unset / any other value keeps the wizard dark on backend builds.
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
 * Client mirror of API `MYCASHBACK_CLAIM_ENABLED`. Only the literal `true`
 * (case-insensitive) enables live claim wiring — fail-closed like the API.
 */
export function resolveMyCashbackClaimClientEnabled(
  value: string | undefined = process.env.EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED,
): boolean {
  return value?.trim().toLowerCase() === "true";
}

export function isMyCashbackClaimClientEnabled(): boolean {
  return resolveMyCashbackClaimClientEnabled();
}

/**
 * Whether the MyCashback link wizard may run.
 *
 * - fixtures → mock OTP demo (no network)
 * - backend + EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED=true → real claim APIs
 * - anything else → unavailable (no fake OTP, no dead-end form as the happy path)
 */
export function isMyCashbackLinkFlowAvailable(
  accountDataSource: AccountDataSource,
  claimClientEnabled: boolean = isMyCashbackClaimClientEnabled(),
): boolean {
  if (isDesignFixtureBuild(accountDataSource)) return true;
  if (accountDataSource === "backend") return claimClientEnabled;
  return false;
}

/**
 * Default post-login landing when the callback is `/` (or missing).
 *
 * Returning users go home so IntroAfterLogin + app-open popup + browse can
 * mount immediately. Only newly created accounts (`is_new_user`) enter the
 * MyCashback link → payment-setup funnel.
 *
 * #957: do not send live new users into `/link-mycashback` while claim is dark —
 * that is the "fill form → no OTP → unavailable" dead end. Send them into
 * `/method/create` instead (same as Skip on the link intro). When claim is
 * live, keep the product funnel to the link intro.
 */
export function resolveDefaultPostLoginPath(
  accountDataSource: AccountDataSource,
  claimClientEnabled: boolean = isMyCashbackClaimClientEnabled(),
  isNewUser: boolean = false,
): "/" | "/link-mycashback" | "/method/create" {
  if (!isNewUser) {
    return "/";
  }
  return isMyCashbackLinkFlowAvailable(accountDataSource, claimClientEnabled)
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
