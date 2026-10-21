import { cutMoney2, sumMoneyLines } from "@gogocash/contracts";
import {
  isCheckWithdrawResponse,
  hasNoMyCashbackLink,
  normalizeCheckMyCashbackResponse,
} from "@mobile/api/walletTypes";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { webProfileWalletSummary } from "@mobile/design/webDesignParity";

export const PROFILE_WALLET_AMOUNT_PLACEHOLDER = "—";

/**
 * A `wallet` value as amount text ("0", "125.40", "1,234.56"), or null. The
 * API also uses `wallet` for a member's crypto wallet (the native sign-in
 * handoff sends `wallet ?? address`), so an 0x address can arrive in the same
 * field and must never be shown as money.
 */
export function readWalletAmountText(wallet: unknown): string | null {
  if (typeof wallet === "number") {
    return Number.isFinite(wallet) ? String(wallet) : null;
  }
  if (typeof wallet !== "string") {
    return null;
  }
  const trimmed = wallet.trim();
  return /^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(trimmed) ? trimmed : null;
}

function readSessionWalletAmount(sessionWallet: string | null | undefined): string | null {
  const amount = readWalletAmountText(sessionWallet);
  // Whole-baht session strings ("0.00", "125.00") drop the noise decimals —
  // founder feedback 2026-07-11: a zero balance reads "0", not "0.00".
  return amount ? amount.replace(/\.0+$/, "") : null;
}

/** #3106: money is shown cut to 2 decimals, never rounded up. */
export function formatProfileWalletAmountTHB(amount: number): string {
  const cut = cutMoney2(amount);
  return cut.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(cut) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export type ProfileCashbackBreakdownRow = {
  label: string;
  subtitle: string;
  amount: string;
};

export type ProfileCashbackLiveContext = {
  gogocashTHB: number;
  /** Withdrawable linked MyCashback, or null when there is none to show. */
  linkedMyCashbackTHB: number | null;
};

/**
 * Breakdown rows are always shown with two decimals, unlike the headline amount
 * (`formatProfileWalletAmountTHB`, which drops `.00` on whole baht per founder
 * feedback 2026-07-11). A column of amounts has to align on the decimal point,
 * and the design fixtures are written the same way ("675.00", "2,505.24").
 */
function formatBreakdownAmountTHB(amount: number): string {
  return cutMoney2(amount).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * The profile "BALANCE BREAKDOWN" rows.
 *
 * In LIVE mode these are backend-derived: `live.linkedMyCashbackTHB` comes from
 * POST /withdraw/check-my-cashback and `live.gogocashTHB` from POST
 * /withdraw/check. Both numbers are real, which is what the #810 rule in
 * myCashbackSurfaces.ts requires — it forbids fabricated figures, not a split.
 *
 * Shown ONLY when there is a linked MyCashback balance. With GoGoCash money
 * alone the split is a single row under a heading that promises a breakdown by
 * source, which says nothing and implies a second source is missing.
 *
 * Omitting `live` preserves the original behaviour — hide in backend mode — so
 * callers that have no live context cannot accidentally render a partial split.
 * Fixtures mode always returns the design rows untouched.
 */
export function resolveProfileCashbackBreakdownRows<T>(
  accountDataSource: AccountDataSource,
  fixtureRows: ReadonlyArray<T>,
  live?: ProfileCashbackLiveContext,
): ReadonlyArray<T | ProfileCashbackBreakdownRow> {
  if (accountDataSource !== "backend") {
    return fixtureRows;
  }

  if (!live || live.linkedMyCashbackTHB === null) {
    return [];
  }

  return [
    {
      label: "MyCashback balance",
      subtitle: "Subject to withdrawal conditions",
      amount: formatBreakdownAmountTHB(live.linkedMyCashbackTHB),
    },
    {
      label: "GoGoCash balance",
      subtitle: "GoGoCash",
      amount: formatBreakdownAmountTHB(live.gogocashTHB),
    },
  ];
}

/**
 * Withdrawable linked-MyCashback THB, or null when there is nothing to show.
 *
 * Returns null — not 0 — for every non-showable case, so callers have one thing
 * to check and cannot accidentally render a "0.00 MyCashback" row that implies a
 * link the user may not have.
 *
 * ZERO AND NEGATIVE BOTH RETURN NULL. `availableTHB` is
 * `totalMyCashbackTHB - totalWithdrawnTHB` (see CheckMyCashbackResponse), and
 * withdraw.service documents a contested pre-#810 withdrawal being deducted in
 * full from every linked user, so negative is reachable. Feeding that into the
 * card's total would display LESS than the GoGoCash balance the member can
 * actually withdraw — a worse lie than omitting the row. A MyCashback overdraft
 * is not a claim on GoGoCash money; the two settle through different flows.
 *
 * Fails closed on anything unrecognised, per the #810 rule in
 * myCashbackSurfaces.ts: a live build shows only what the backend returned.
 */
export function resolveLinkedMyCashbackAvailableTHB(
  accountDataSource: AccountDataSource,
  walletMyCashbackData: unknown,
): number | null {
  // Fixtures mode keeps the design fixture authoritative (webProfileInfoCashbackCard),
  // exactly as resolveProfileCashbackBreakdownRows already does.
  if (accountDataSource !== "backend") {
    return null;
  }

  const payload = normalizeCheckMyCashbackResponse(walletMyCashbackData);
  if (!payload || hasNoMyCashbackLink(payload)) {
    return null;
  }

  return payload.availableTHB > 0 ? payload.availableTHB : null;
}

/**
 * Does this member hold a linked MyCashback account?
 *
 * #1419 — the wallet hides the MyCashback row for members who do not have the
 * product, because a 0.00 row for something you never signed up for is noise and
 * makes the balance look emptier than it is.
 *
 * This cannot be derived from the amount. `resolveLinkedMyCashbackAvailableTHB`
 * above returns null for BOTH an unlinked account and a linked one sitting at
 * zero, and the wallet screen then drops the extra entirely — so by the time a
 * metric row exists, "not linked" and "linked, nothing in it" are the same
 * value. The unlinked flags are the real signal.
 *
 * Both are checked, and `myCashbackUserUnlinked` is the one that actually fires
 * here. `myCashbackAccountUnlinked` is set only when the subject is a MyCashback
 * ACCOUNT nobody holds, which withdraw.service reaches only after the `users`
 * lookup misses — and this endpoint authenticates with Firebase and passes
 * `req.user.sub`, always a User `_id`, so that lookup always hits. Checking it
 * alone meant this function returned `true` for every member on every call and
 * #1419 never hid anything: members who never held MyCashback still saw a row
 * reading 0.00, which is what issue #1468 reports from the app side.
 *
 * Unknown resolves to `null`: registration must be proven before the UI exposes
 * the MyCashback relationship, but callers must not mistake an in-flight or
 * failed read for an authoritative unlinked result. A registered member's valid
 * zero-balance payload still resolves to `true`, so visibility never depends on
 * having money left to withdraw.
 */
export function resolveMyCashbackAccountLinked(
  accountDataSource: AccountDataSource,
  walletMyCashbackData: unknown,
): boolean | null {
  if (accountDataSource === "fixtures") {
    return true;
  }

  if (accountDataSource !== "backend") {
    return null;
  }

  const payload = normalizeCheckMyCashbackResponse(walletMyCashbackData);
  if (!payload) {
    return null;
  }

  return !hasNoMyCashbackLink(payload);
}

/**
 * The card's "AVAILABLE TO WITHDRAW" figure: GoGoCash plus linked MyCashback.
 *
 * Summed in satang (integer minor units) rather than baht floats. Plain addition
 * gives 0.1 + 0.2 = 0.30000000000000004, and a balance must not display
 * trailing-noise digits or round up past what is actually payable: each part
 * is cut to the satang, never rounded (#3106, `sumMoneyLines`).
 */
export function resolveProfileCashbackTotalTHB(
  gogocashTHB: number,
  linkedMyCashbackTHB: number | null,
): number {
  if (linkedMyCashbackTHB === null) {
    return gogocashTHB;
  }

  return sumMoneyLines([gogocashTHB, linkedMyCashbackTHB]);
}

export function resolveProfileWalletAmount(
  accountDataSource: AccountDataSource,
  sessionWallet: string | null | undefined,
  walletData: unknown,
): string {
  if (accountDataSource === "backend") {
    // The live wallet-check resource is the same authoritative source the
    // Wallet screen renders from — it must win over `session.wallet`, which
    // is synced from GET /user/profile and can lag behind or hold an
    // unrelated cached value (e.g. a stale "0.00").
    if (isCheckWithdrawResponse(walletData)) {
      return formatProfileWalletAmountTHB(walletData.netAmountTHB);
    }

    return readSessionWalletAmount(sessionWallet) ?? PROFILE_WALLET_AMOUNT_PLACEHOLDER;
  }

  return readSessionWalletAmount(sessionWallet) ?? webProfileWalletSummary.amount;
}

/**
 * Resolve the currency label shown next to the profile wallet amount.
 * `session.region` is the backend's canonicalized ISO-3166-1 alpha-2 country
 * code (see apps/api/src/utils/country.ts toIso2Server), e.g. "TH" — never
 * the English display name "Thailand".
 */
export function resolveProfileCurrency(region: unknown): string {
  if (typeof region !== "string" || !region.trim()) {
    return webProfileWalletSummary.currency;
  }

  return region.trim().toUpperCase() === "TH" ? webProfileWalletSummary.currency : "USD";
}
