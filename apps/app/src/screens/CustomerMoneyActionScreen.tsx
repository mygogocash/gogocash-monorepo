import { useQueryClient } from "@tanstack/react-query";
import { secureRandomUUID } from "@mobile/security/secureRandomId";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Landmark as BankIcon,
  Smartphone as PhoneIcon,
  Wallet as CryptoIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import {
  resolvePayoutMethodTabs,
  type PayoutMethodTab,
} from "@mobile/api/backendIntegrationScope";
import { ApiError } from "@mobile/api/client";
import { isMaintenanceError } from "@mobile/api/maintenanceError";
import { isStaleWithdrawCommandError } from "@mobile/withdraw/staleWithdrawCommand";
import {
  trackWithdrawBlocked,
  trackWithdrawFailed,
  trackWithdrawFormError,
  trackWithdrawMethodSelected,
  trackWithdrawStarted,
} from "@mobile/analytics/events";
import {
  mapWithdrawClientFailure,
  mapWithdrawFormError,
  userCopyForWithdrawFailure,
  WITHDRAW_CLIENT_FAILURE_REASON,
} from "@mobile/analytics/withdrawTelemetry";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { invalidateCustomerWalletQueries } from "@mobile/account/invalidateCustomerWalletQueries";
import { shouldRenderMyCashbackFixtureSummary } from "@mobile/account/myCashbackSurfaces";
import { useLinkedMyCashbackAvailableTHB } from "@mobile/account/useProfileWalletAmount";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { isMiniPayRuntime } from "@mobile/auth/minipaySiwe";
import {
  createWithdrawApi,
  type ManualWithdrawCurrency,
  type WithdrawFeePreviewResponse,
} from "@mobile/withdraw/api";
import {
  nextCouponApplyGeneration,
  shouldAcceptCouponPreview,
} from "@mobile/withdraw/couponApplyGeneration";
import {
  getPlayIntegrityHeaders,
  isPlayIntegrityRefusal,
  maybeShowPlayIntegrityRemediation,
  playIntegrityChallengePost,
  playIntegrityErrorCopy,
  type PlayIntegrityHeaders,
} from "@mobile/withdraw/playIntegrity";
import { usePublicCountries } from "@mobile/i18n/usePublicCountries";
import { resolveWithdrawFeeAndMin } from "@mobile/withdraw/resolveWithdrawFeeAndMin";
import { takeWithdrawCouponHandoff } from "@mobile/withdraw/withdrawCouponHandoff";
import {
  hasWithdrawCurrencyPrecision,
  isWithdrawAmountAboveAvailableBalance,
  localWithdrawFeePreview,
  toThbMinorUnits,
} from "@mobile/withdraw/withdrawFeePreview";
import {
  GoGoPassWithdrawMoment,
  type GoGoPassWithdrawWaiver,
} from "@mobile/billing/upsell/GoGoPassMoments";
import { goGoPassWaiverLabel } from "@mobile/billing/upsell/gogoPassUpsellModel";
import { isGoGoPassUpsellBuildEnabled } from "@mobile/billing/upsell/useGoGoPassUpsellAudience";
import {
  clearPendingWithdrawCommand,
  fingerprintWithdrawEffect,
  readPendingWithdrawCommand,
  resolveWithdrawCommandUserScope,
  writePendingWithdrawCommand,
} from "@mobile/withdraw/withdrawCommandStorage";
import {
  usePayoutMethods,
  type PayoutMethodDraft,
} from "@mobile/withdraw/usePayoutMethods";
import {
  formatBilingualAccountName,
  isDigitPayoutAccountInput,
  normalizeDigitPayoutAccountInput,
  parseBilingualAccountName,
  PayoutAccountValidationError,
  type PayoutMethod,
} from "@mobile/withdraw/payoutMethodModel";
import {
  PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS,
  PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS,
  canonicalThaiMobile,
} from "@gogocash/contracts";
import {
  resolveWithdrawAvailableBalance,
  resolveWithdrawAvailableBalanceUsd,
  shouldBlockWithdrawForm,
} from "@mobile/withdraw/withdrawWalletGate";
import { resolveWithdrawAmountProblem } from "@mobile/withdraw/withdrawAmountProblem";
import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB,
  resolveMyCashbackInclusionAmount,
  resolveMyCashbackInclusionBlocker,
  resolveWithdrawReceiveTotalTHB,
} from "@mobile/withdraw/mycashbackWithdrawInclusion";
import { WalletSkeleton } from "@mobile/components/Skeleton";

export { resolveWithdrawFeeAndMin } from "@mobile/withdraw/resolveWithdrawFeeAndMin";
export {
  resolveWithdrawAvailableBalance,
  resolveWithdrawAvailableBalanceUsd,
  shouldBlockWithdrawForm,
} from "@mobile/withdraw/withdrawWalletGate";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { haptics } from "@mobile/lib/haptics";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  toastErrorMessages,
  userErrorMessageFromUnknown,
} from "@mobile/i18n/toastMessages";
import { captureHandledException } from "@mobile/observability/client";
import { classifyClientError } from "@mobile/observability/exceptionIdentity";
import {
  mobileShellLayout,
  webWithdrawMethodPage,
} from "@mobile/design/webDesignParity";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing } from "@mobile/theme/tokens";
import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";
import {
  MyCashbackOverview,
  PayoutMethodList,
} from "@mobile/screens/customerMoneyAction/MoneyActionInfoSections";
import { MoneyActionNotices } from "@mobile/screens/customerMoneyAction/MoneyActionNotices";
import { formatThb, withdrawCopy } from "@mobile/screens/customerMoneyAction/moneyActionCopy";
import { createMoneyActionScreenStyles } from "@mobile/screens/customerMoneyAction/moneyActionStyles";
import {
  BankPayoutForm,
  CryptoPayoutForm,
  PayoutMethodActions,
  PromptPayPayoutForm,
} from "@mobile/screens/customerMoneyAction/PayoutMethodForms";
import {
  WithdrawAmountField,
  WithdrawCardHeader,
  WithdrawMyCashbackToggle,
  WithdrawScreenTitle,
} from "@mobile/screens/customerMoneyAction/WithdrawAmountSection";
import { WithdrawCouponCard } from "@mobile/screens/customerMoneyAction/WithdrawCouponCard";
import { isDesignMixOn } from "@mobile/design/designMix";
import { MethodGuide } from "@mobile/screens/guide/method/MethodGuide";
import { NewMemberPayoutSaved } from "@mobile/screens/guide/newMember/NewMemberPayoutSaved";
import { NEW_MEMBER_SOURCE } from "@mobile/screens/guide/newMember/newMemberModel";
import { WithdrawGuide } from "@mobile/screens/guide/withdraw/WithdrawGuide";
import {
  withdrawConfirmationId,
  withdrawGuideMethods,
  type WithdrawGuideReceipt,
} from "@mobile/screens/guide/withdraw/withdrawGuideModel";
import { WithdrawMethodField } from "@mobile/screens/customerMoneyAction/WithdrawMethodField";
import { WithdrawTotals } from "@mobile/screens/customerMoneyAction/WithdrawTotals";
import { SolanaWalletWithdrawPanel } from "@mobile/screens/customerMoneyAction/SolanaWalletWithdrawPanel";
import { useSolanaWithdrawOption } from "@mobile/withdraw/solana/useSolanaWithdrawOption";

type MoneyActionMode = "method" | "methodCreate" | "myCashback" | "withdraw";

function isConfirmedWithdrawSubmission(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;

  const response = value as Record<string, unknown>;
  const nested = response.data;
  if (nested && typeof nested === "object") {
    const record = nested as Record<string, unknown>;
    const okFlag = response.status === "success" || response.success === true;
    return (
      okFlag &&
      typeof record._id === "string" &&
      record._id.trim().length > 0 &&
      typeof record.status === "string" &&
      record.status.trim().length > 0
    );
  }

  // Keep compatibility with older API adapters/tests that already unwrap the
  // service envelope before returning the withdrawal record.
  return (
    typeof response._id === "string" &&
    response._id.trim().length > 0 &&
    typeof response.status === "string" &&
    response.status.trim().length > 0
  );
}

// Bug-hunt fixes (#1, #2): parse the withdrawal amount by stripping thousands separators and rejecting
// junk — raw parseFloat turned "1,500.00" into 1 and "500abc" into 500. `evaluateWithdraw` is a pure
// decision shared by the submit handler and the button's disabled state so a second tap can't
// double-deduct after a successful submission.
export function parseWithdrawAmount(input: string): number {
  const cleaned = input.replace(/,/g, "").trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return Number.NaN;
  }
  return Number.parseFloat(cleaned);
}

export type WithdrawDecision =
  { ok: true; amount: number } | { ok: false; error: string | null };

const WITHDRAW_METHOD_REQUIRED_MESSAGE =
  "Select a payout method before confirming withdrawal.";

export function evaluateWithdraw(
  input: string,
  balance: number | null,
  hasMethod: boolean,
  alreadySubmitted: boolean,
  min = 0,
  currency = "THB",
): WithdrawDecision {
  if (alreadySubmitted) {
    return { ok: false, error: null };
  }
  // Unknown balance (wallet payload still loading or unusable) is NOT zero.
  // Silently refuse without an "insufficient" verdict — the form is gated by
  // blockWithdrawForm in this state, so a funded member must never be told their
  // cashback is gone just because we could not resolve their balance yet.
  if (balance === null) {
    return { ok: false, error: null };
  }
  const amount = parseWithdrawAmount(input);
  if (Number.isNaN(amount) || amount <= 0) {
    return { ok: false, error: "Please enter a valid withdrawal amount." };
  }
  if (!hasWithdrawCurrencyPrecision(amount, currency)) {
    return { ok: false, error: "Please enter a valid withdrawal amount." };
  }
  if (amount < min) {
    // Return a parameterized template (not a pre-interpolated string) so tc() can reverse-resolve it
    // to Thai; the render site substitutes {min} with the formatted floor AFTER translation.
    return { ok: false, error: "Minimum withdrawal is {min} THB." };
  }
  const exceedsBalance = isWithdrawAmountAboveAvailableBalance(
    amount,
    balance,
    currency,
  );
  if (exceedsBalance) {
    return { ok: false, error: "Insufficient available balance." };
  }
  if (!hasMethod) {
    return {
      ok: false,
      error: WITHDRAW_METHOD_REQUIRED_MESSAGE,
    };
  }
  return { ok: true, amount };
}

/**
 * Keep the long Thai MyCashback label readable on compact Android phones.
 * Adaptive stacking preserves font scaling; proportionally shrinking the whole
 * screen would make text and touch targets inaccessible (#1207).
 */
export function shouldStackWithdrawMyCashbackToggle(width: number): boolean {
  return width < 360;
}

const WITHDRAW_WALLET_FIXTURE_NET_AMOUNT_THB = 3180.24;
const WITHDRAW_METHOD_DUPLICATE_CODE = "WITHDRAW_METHOD_DUPLICATE";
// Design B uses a handed-over coupon on its own; the pause lets "500" finish
// typing before the server is asked about "5" or "50".
const ARRIVED_COUPON_DELAY_MS = 400;
/*
 * UX-14-AC04 — accept-then-timeout copy. The request may have reached the
 * server, so this must read as uncertainty, never as a refusal: retry reuses
 * the effect-bound idempotency key, which is what makes "before trying again"
 * safe rather than brave.
 */
const withdrawUncertainCopy =
  "Connection interrupted. Your withdrawal may have been received — check your wallet before trying again.";
const WITHDRAW_METHOD_DUPLICATE_MESSAGE =
  "This withdrawal method is already saved. Edit the existing method or use a different account.";
const LEGACY_WITHDRAW_METHOD_DUPLICATE_MESSAGES = new Set([
  "Account number already exists",
  "This payout method is already saved.",
]);

function isDuplicateWithdrawMethodError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.code === WITHDRAW_METHOD_DUPLICATE_CODE ||
      LEGACY_WITHDRAW_METHOD_DUPLICATE_MESSAGES.has(error.message.trim()))
  );
}

/**
 * Expected, handled withdraw outcomes that must stay OUT of Error Tracking:
 * server-side 4xx business/validation rejections (min amount, insufficient
 * balance, blocked, invalid method) and the client-side pre-submit guards
 * (session changed, invalid confirmation, no session store). Genuine crashes
 * and network/unknown failures still get captured. Mirrors the save path.
 *
 * #3041 — a maintenance refusal is a 5xx but expected too: a planned window
 * refused the request before anything was written, and capturing it would open
 * one issue per member who tried during the window.
 */
function isExpectedWithdrawOutcome(error: unknown): boolean {
  if (isMaintenanceError(error)) {
    return true;
  }
  if (error instanceof ApiError) {
    return error.status >= 400 && error.status < 500;
  }
  const reason = mapWithdrawClientFailure(error);
  return (
    reason === WITHDRAW_CLIENT_FAILURE_REASON.SESSION_CHANGED ||
    reason === WITHDRAW_CLIENT_FAILURE_REASON.INVALID_CONFIRMATION ||
    reason === WITHDRAW_CLIENT_FAILURE_REASON.NO_SESSION
  );
}

function firstSearchParam(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw.trim().toUpperCase() : "";
}

export function CustomerMoneyActionScreen({ mode }: { mode: MoneyActionMode }) {
  // Withdraw and payout-method create/edit: Android window protection
  // (obscured touches, overlays) while this route is focused.
  useSecureWindow();
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  /**
   * Return the member to the screen they arrived from.
   *
   * `router.back()` is a no-op when there is no history to pop — a deep link or a
   * refresh straight onto this URL — so it falls back to the page this mode belongs
   * under, which is what the fixed hrefs used to do unconditionally.
   */
  const goBackToOrigin = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(mode === "methodCreate" ? "/method" : "/wallet");
  }, [mode, router]);
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const stackMyCashbackToggle = shouldStackWithdrawMyCashbackToggle(width);
  const stackCouponField = width < 480;
  const env = getMobileEnv();
  const queryClient = useQueryClient();
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = useMemo(
    () => resolveMobileSessionIdentity(sessionSnapshot),
    [sessionSnapshot?._id, sessionSnapshot?.access_token],
  );
  const formOwnerRef = useRef<MobileSessionIdentity | null>(snapshotIdentity);
  useEffect(() => {
    if (!formOwnerRef.current && snapshotIdentity) {
      formOwnerRef.current = snapshotIdentity;
    }
  }, [snapshotIdentity]);
  const withdrawFormAttemptRef = useRef(0);
  const methodSaveAttemptRef = useRef(0);
  const withdrawStartedRef = useRef(false);
  const minipayRuntime = Platform.OS === "web" && isMiniPayRuntime();
  // Server-authoritative launch market (M0.1). Non-TH markets get the
  // stablecoin payout tab on every platform (M1) — their launch rail.
  const sessionMarket =
    typeof sessionSnapshot?.market === "string"
      ? sessionSnapshot.market
      : undefined;
  // Shared by the payout tabs and the fee mirror below. Both ask the contracts
  // helpers which rails and which fee lane a market has, and both answer wrong
  // for a registry-only market when the registry is missing (#2185 Phase 1b).
  const { countries: registryCountries } = usePublicCountries();
  const payoutMethodTabs = useMemo(
    () =>
      resolvePayoutMethodTabs(env.accountDataSource, {
        minipayRuntime,
        market: sessionMarket,
        countries: registryCountries,
      }),
    [env.accountDataSource, minipayRuntime, sessionMarket, registryCountries],
  );
  // #1906: every pill must be driven by this list. Reading only the crypto
  // boolean made the stablecoin-only rule additive — it revealed the crypto tab
  // for VN/PH/LA but never hid the Thai fiat tabs, so a non-TH member could
  // still file a THB bank withdrawal no operator can settle.
  const showBankPayoutTab = payoutMethodTabs.includes("bank");
  const showPromptPayPayoutTab = payoutMethodTabs.includes("promptpay");
  const showCryptoPayoutTab = payoutMethodTabs.includes("crypto");
  // Bank stays the default wherever it is offered. `PAYOUT_METHOD_TABS` is
  // ordered ["promptpay", "bank", "crypto"], so seeding from [0] would have
  // silently moved every Thai member's Add Payout Method screen onto PromptPay.
  // Only a market with no bank rail falls through to its first allowed tab.
  const defaultPayoutTab: PayoutMethodTab = showBankPayoutTab
    ? "bank"
    : (payoutMethodTabs[0] ?? "bank");
  const { methods, saveMethod, findMethodById } = usePayoutMethods();
  const {
    id: editMethodId,
    coupon: couponQuery,
    from: openedFrom,
  } = useLocalSearchParams<{
    coupon?: string | string[];
    from?: string | string[];
    id?: string;
  }>();
  // Local design mix: opened from the new-member page, a save offers "Go to Home" once.
  const fromNewMember =
    mode === "methodCreate" &&
    isDesignMixOn("guideNewMember") &&
    openedFrom === NEW_MEMBER_SOURCE;
  const [newMemberSaved, setNewMemberSaved] = useState(false);
  const editMethod = editMethodId ? findMethodById(editMethodId) : undefined;
  const isEditingMethod = Boolean(editMethod);

  const [selectedMethodId, setSelectedMethodId] = useState("");
  const [
    withdrawMethodValidationAttempted,
    setWithdrawMethodValidationAttempted,
  ] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState("");
  // Same class of bug as the createTab default: a stablecoin-only market has no
  // bank rail, so seeding "bank_transfer" points the submit path at a rail the
  // server now rejects (#1906).
  const [withdrawMethod, setWithdrawMethod] = useState(
    defaultPayoutTab === "crypto" ? "minipay_manual" : "bank_transfer",
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const [fixturesWithdrawn, setFixturesWithdrawn] = useState(0);
  const [withdrawing, setWithdrawing] = useState(false);
  const [couponInput, setCouponInput] = useState(firstSearchParam(couponQuery));
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(
    null,
  );
  const [appliedFeePreview, setAppliedFeePreview] =
    useState<WithdrawFeePreviewResponse | null>(null);
  // GoGoPass (slice B4): a member's server-quoted waiver, reported by
  // GoGoPassWithdrawMoment. Only mounted when the upsell flag is on.
  const [gogoPassWaiver, setGoGoPassWaiver] =
    useState<GoGoPassWithdrawWaiver | null>(null);
  const gogoPassMomentMounted =
    mode === "withdraw" && isGoGoPassUpsellBuildEnabled();
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponApplying, setCouponApplying] = useState(false);
  const [couponFocused, setCouponFocused] = useState(false);
  /** #1159 — opt-in; default OFF so MCB is never invisible. */
  const [includeMyCashback, setIncludeMyCashback] = useState(false);
  const couponApplyGenerationRef = useRef(0);
  // The code the coupon page (or Daily Rewards) handed over, upper-cased.
  const [arrivedCouponCode, setArrivedCouponCode] = useState(
    () => firstSearchParam(couponQuery).trim().toUpperCase() || null,
  );
  useEffect(() => {
    const next = firstSearchParam(couponQuery);
    if (!next) return;
    setCouponInput((current) => (current.trim() ? current : next));
    setArrivedCouponCode(next.trim().toUpperCase());
  }, [couponQuery]);
  // A member-bound coupon (Daily Rewards) arrives through a one-shot in-memory
  // handoff, never the URL: a bearer code in `?coupon=` would sit in
  // window.location on web, where analytics read the page URL.
  useEffect(() => {
    if (mode !== "withdraw") return;
    const handedOff = takeWithdrawCouponHandoff();
    if (!handedOff) return;
    setCouponInput((current) => (current.trim() ? current : handedOff));
    setArrivedCouponCode(handedOff.trim().toUpperCase());
  }, [mode]);
  const withdrawCommandRef = useRef<{
    effectFingerprint: string;
    key: string;
    userScope: string;
  } | null>(null);
  const walletResource = useCustomerAccountResource({
    fixtureData: { netAmountTHB: WITHDRAW_WALLET_FIXTURE_NET_AMOUNT_THB },
    resourceId: "wallet",
    enabled: mode === "withdraw" && env.accountDataSource === "backend",
  });
  const linkedMyCashbackTHB = useLinkedMyCashbackAvailableTHB();
  const balance = useMemo(() => {
    // A genuine zero-balance wallet normalizes to "ready" with netAmountTHB 0
    // (checkWithdraw always returns totals), so a real zero flows through the
    // resolver as 0 — not as "empty". The wallet resource now only reports
    // "empty"/unusable for a payload it cannot parse, which resolves to null here
    // (unknown), driving blockWithdrawForm → wallet-load error + retry rather than
    // a fake ฿0 that produced a false "Insufficient available balance."
    return resolveWithdrawAvailableBalance(
      env.accountDataSource,
      walletResource.data,
      fixturesWithdrawn,
      WITHDRAW_WALLET_FIXTURE_NET_AMOUNT_THB,
    );
  }, [env.accountDataSource, fixturesWithdrawn, walletResource.data]);
  const balanceUsd = useMemo(() => {
    return resolveWithdrawAvailableBalanceUsd(
      env.accountDataSource,
      walletResource.data,
    );
  }, [env.accountDataSource, walletResource.data]);
  const blockWithdrawForm =
    shouldBlockWithdrawForm(env.accountDataSource, walletResource.status) ||
    (env.accountDataSource === "backend" && balance === null);
  const knownBalance = balance ?? 0;
  const knownBalanceUsd = balanceUsd ?? 0;
  const isMiniPayWithdraw = withdrawMethod === "minipay_manual";
  // #2997 Solana USDC lane: offered only when the B1 build ceiling, the MWA
  // module and GET /withdraw/solana/config agree; still listed while a claim
  // is active or the panel is mid-flow. It owns its own form.
  const solanaWithdraw = useSolanaWithdrawOption({
    enabled: mode === "withdraw" && env.accountDataSource === "backend",
  });
  const isSolanaWithdraw =
    withdrawMethod === "solana_usdc" && solanaWithdraw.listed;
  useEffect(() => {
    if (withdrawMethod === "solana_usdc" && !solanaWithdraw.listed) {
      setWithdrawMethod(defaultPayoutTab === "crypto" ? "minipay_manual" : "bank_transfer");
    }
  }, [defaultPayoutTab, solanaWithdraw.listed, withdrawMethod]);
  // Local design mix: Withdraw design B on a phone (owner approved 2026-10-14).
  // MiniPay, the Solana lane, the crypto-only markets and GoGoPass (its fee
  // waiver and offer) keep today's page: the drawing has none of them.
  const guideWithdraw =
    mode === "withdraw" &&
    !isDesktop &&
    isDesignMixOn("guideWithdraw") &&
    !minipayRuntime &&
    !solanaWithdraw.listed &&
    defaultPayoutTab !== "crypto" &&
    !gogoPassMomentMounted;
  // Design B has no MyCashback switch: whatever is available is added
  // automatically (owner, 2026-10-14). Everyone else keeps today's opt-in.
  const includeMyCashbackNow = guideWithdraw
    ? (linkedMyCashbackTHB ?? 0) > 0
    : includeMyCashback;
  const [guideReceipt, setGuideReceipt] = useState<WithdrawGuideReceipt | null>(
    null,
  );

  const { fee: withdrawFee, min: minWithdraw } = useMemo(
    () =>
      resolveWithdrawFeeAndMin(
        env.accountDataSource,
        walletResource.data,
        // Without the market the mirror resolves the default (TH) lane and can
        // quote a fee the server will not charge for a non-TH member (#1905).
        sessionMarket,
        // ...and without the registry a market outside the eight compiled seeds
        // misses usd-lane-default, quoting the USD scalar minimum against a
        // server that accepts the lane minimum (#2185 Phase 1b).
        registryCountries,
      ),
    [
      env.accountDataSource,
      walletResource.data,
      sessionMarket,
      registryCountries,
    ],
  );

  // Form states (methodCreate)
  const [createTab, setCreateTab] = useState<PayoutMethodTab>(defaultPayoutTab);
  const [ppIdType, setPpIdType] = useState<"phone" | "citizen">("phone");
  const [ppCode, setPpCode] = useState("");
  const [ppThaiName, setPpThaiName] = useState("");
  const [ppEnglishName, setPpEnglishName] = useState("");
  const [ppIsDefault, setPpIsDefault] = useState(false);

  const [bankName, setBankName] = useState("");
  const [bankAccountNo, setBankAccountNo] = useState("");
  const [bankAccountName, setBankAccountName] = useState("");
  const [bankEnglishName, setBankEnglishName] = useState("");
  const [bankIsDefault, setBankIsDefault] = useState(false);

  const [cryptoAddress, setCryptoAddress] = useState("");
  const [cryptoIsDefault, setCryptoIsDefault] = useState(false);

  /**
   * Whether Save has anything to do.
   *
   * Editing compares against the stored method, so re-saving an untouched form is not
   * offered at all — it would spend a write and can surface an error for a member who
   * changed nothing. Adding asks instead whether the active tab's identifying field is
   * filled, because "unchanged" is meaningless on a blank form. Field-level validation
   * still runs on submit; this only decides whether the button is live.
   */
  const hasPayoutChanges = useMemo(() => {
    if (isEditingMethod && editMethod) {
      return (
        bankName.trim() !== editMethod.bankName.trim() ||
        formatBilingualAccountName(bankAccountName, bankEnglishName) !==
          editMethod.accountName.trim() ||
        bankAccountNo.trim() !== editMethod.accountNo.trim() ||
        bankIsDefault !== editMethod.isDefault
      );
    }
    if (createTab === "bank") {
      return Boolean(
        bankName.trim() &&
        bankAccountNo.trim() &&
        bankAccountName.trim() &&
        bankEnglishName.trim(),
      );
    }
    if (createTab === "promptpay") {
      return Boolean(ppCode.trim());
    }
    return Boolean(cryptoAddress.trim());
  }, [
    bankAccountName,
    bankAccountNo,
    bankEnglishName,
    bankIsDefault,
    bankName,
    createTab,
    cryptoAddress,
    editMethod,
    isEditingMethod,
    ppCode,
  ]);
  const [manualCurrency, setManualCurrency] =
    useState<ManualWithdrawCurrency>("cUSD");
  const [miniPayWithdrawAddress, setMiniPayWithdrawAddress] = useState("");

  useEffect(() => {
    if (!minipayRuntime) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const store = await getSharedSessionStore();
        const session = await store?.getSession();
        const ownerIdentity =
          formOwnerRef.current ?? resolveMobileSessionIdentity(session);
        if (
          !ownerIdentity ||
          !mobileSessionMatchesIdentity(session, ownerIdentity)
        ) {
          return;
        }
        formOwnerRef.current = ownerIdentity;
        const fromSession =
          typeof session?.wallet === "string" ? session.wallet.trim() : "";
        if (fromSession && /^0x[a-fA-F0-9]{40}$/i.test(fromSession)) {
          if (!cancelled) {
            setMiniPayWithdrawAddress(fromSession);
            setCryptoAddress((current) => current || fromSession);
          }
          return;
        }
      } catch {
        // Fall through — address stays empty until the user pastes one.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [minipayRuntime]);

  // Coerce in BOTH directions: the old effect only handled crypto→bank, so a
  // non-TH session left on the hardcoded "bank" default kept a disallowed tab
  // selected even once the pills were gated (#1906).
  useEffect(() => {
    if (!payoutMethodTabs.includes(createTab)) {
      setCreateTab(defaultPayoutTab);
    }
  }, [createTab, defaultPayoutTab, payoutMethodTabs]);

  // Notifications
  const [errors, setErrors] = useState<string[]>([]);
  const [successMsg, setSuccessMsg] = useState("");
  const clearWithdrawMethodValidation = useCallback(() => {
    setWithdrawMethodValidationAttempted(false);
    setErrors((current) =>
      current.filter(
        (message) => message !== tc(WITHDRAW_METHOD_REQUIRED_MESSAGE),
      ),
    );
  }, [tc]);
  // Web: track which editable input has focus so we can swap its wrapper border to brand green
  // (and suppress the orange OS-accent UA outline). Keyed per field since several inputs coexist.
  const [focusedField, setFocusedField] = useState<string | null>(null);
  // Design B pays only to the methods it lists, so a hidden one is never picked.
  const payableMethods = useMemo(
    () => (guideWithdraw ? withdrawGuideMethods(methods) : methods),
    [guideWithdraw, methods],
  );
  const selectedMethod = payableMethods.find((m) => m.id === selectedMethodId);

  useEffect(() => {
    if (
      selectedMethodId &&
      payableMethods.some((method) => method.id === selectedMethodId)
    ) {
      return;
    }
    const defaultMethodId =
      payableMethods.find((method) => method.isDefault)?.id ?? "";
    setSelectedMethodId(defaultMethodId);
    if (defaultMethodId) {
      clearWithdrawMethodValidation();
    }
  }, [clearWithdrawMethodValidation, payableMethods, selectedMethodId]);
  // "You will receive" = entered amount minus the flat withdraw fee (never negative).
  // null when no valid positive amount is entered yet, so the row reads "—" instead of a
  // misleading "0.00 THB" on the empty form.
  const parsedWithdrawAmount = parseWithdrawAmount(withdrawAmount);
  const localFeePreviewResult =
    Number.isNaN(parsedWithdrawAmount) ||
    parsedWithdrawAmount <= 0 ||
    blockWithdrawForm
      ? null
      : localWithdrawFeePreview({
          amount: parsedWithdrawAmount,
          availableBalance: knownBalance,
          baseFee: withdrawFee,
          minWithdraw,
        });
  const localFeePreview =
    localFeePreviewResult && !("ok" in localFeePreviewResult)
      ? localFeePreviewResult
      : null;
  /*
    The preview already refuses an unusable amount and says why; the screen used
    to keep only the success case, so every refusal read as the same em dash.
  */
  const withdrawAmountProblem = resolveWithdrawAmountProblem(
    localFeePreviewResult && "ok" in localFeePreviewResult
      ? localFeePreviewResult.reason
      : undefined,
    knownBalance ?? 0,
    minWithdraw,
  );
  // The THB amount in satang, only while the local quote accepts it.
  const withdrawAmountSatang = localFeePreview
    ? toThbMinorUnits(parsedWithdrawAmount)
    : null;
  // A member's GoGoPass waiver is the server's own preview for exactly this
  // amount. A coupon wins (the two never stack), and any other amount is stale.
  const activeGoGoPassWaiver =
    !appliedFeePreview &&
    !isMiniPayWithdraw &&
    gogoPassWaiver !== null &&
    gogoPassWaiver.quote.amountSatang === withdrawAmountSatang
      ? gogoPassWaiver
      : null;
  const gogoPassWaiverLabel = activeGoGoPassWaiver
    ? goGoPassWaiverLabel(activeGoGoPassWaiver.line)
    : null;
  // Once a coupon is applied, its server preview is the complete, immutable quote shown to
  // the customer. Recomputing from only `discount` can disagree with changed fees or balances.
  // The GoGoPass waiver quote is the same kind of server quote.
  const feePreview =
    appliedFeePreview ?? activeGoGoPassWaiver?.quote.preview ?? localFeePreview;
  const gogocashYouWillReceive = feePreview?.you_will_receive ?? null;
  const ggcWithdrawFeeForMcbGate = feePreview?.final_fee ?? withdrawFee;
  const myCashbackIncludedTHB = resolveMyCashbackInclusionAmount(
    Number.isNaN(parsedWithdrawAmount) ? 0 : parsedWithdrawAmount,
    linkedMyCashbackTHB,
    includeMyCashbackNow && !isMiniPayWithdraw,
    knownBalance,
    ggcWithdrawFeeForMcbGate,
  );
  const myCashbackInclusionBlocker =
    includeMyCashbackNow && !isMiniPayWithdraw
      ? resolveMyCashbackInclusionBlocker({
          gogocashWithdrawAmount: Number.isNaN(parsedWithdrawAmount)
            ? 0
            : parsedWithdrawAmount,
          availableMyCashbackTHB: linkedMyCashbackTHB,
          includeMyCashback: true,
          availableGgcThb: knownBalance,
          ggcWithdrawFeeThb: ggcWithdrawFeeForMcbGate,
        })
      : null;
  const showMyCashbackToggle =
    mode === "withdraw" &&
    !isMiniPayWithdraw &&
    !isSolanaWithdraw &&
    linkedMyCashbackTHB != null &&
    linkedMyCashbackTHB > 0;
  const youWillReceive =
    gogocashYouWillReceive === null
      ? null
      : resolveWithdrawReceiveTotalTHB(
          gogocashYouWillReceive,
          myCashbackIncludedTHB,
        );
  const displayFee = feePreview?.final_fee ?? withdrawFee;
  const displayBaseFee = feePreview?.base_fee ?? withdrawFee;
  // number | null — stays null while the wallet balance is unknown/unusable so
  // the summary renders "—" and evaluateWithdraw refuses without an
  // "insufficient" verdict, instead of collapsing an unknown balance to ฿0.
  const displayBalance: number | null =
    feePreview?.available_balance ?? balance;
  const displayDiscount = feePreview?.discount ?? 0;
  const effectiveMinWithdraw = appliedFeePreview?.min_withdraw ?? minWithdraw;

  // Prefill with the full account number from the API — never the masked display
  // (****7890). Saving a mask would fail digits-only validation (#1134).
  useEffect(() => {
    if (!editMethod) {
      return;
    }
    setCreateTab("bank");
    setBankName(editMethod.bankName);
    {
      const names = parseBilingualAccountName(editMethod.accountName);
      setBankAccountName(names.thaiName);
      setBankEnglishName(names.englishName);
    }
    setBankAccountNo(editMethod.accountNo);
    setBankIsDefault(editMethod.isDefault);
  }, [editMethod]);

  // D9 — withdraw funnel start once the wallet balance is known (never while gated).
  useEffect(() => {
    if (
      mode !== "withdraw" ||
      withdrawStartedRef.current ||
      blockWithdrawForm ||
      displayBalance === null
    ) {
      return;
    }
    withdrawStartedRef.current = true;
    trackWithdrawStarted(null, {
      balance: displayBalance,
      entryPoint: "withdraw",
    });
  }, [mode, displayBalance, blockWithdrawForm]);

  const handleSaveMethod = () => {
    const errs: string[] = [];
    // Design B names its boxes "Account name (Thai/English)" (owner,
    // 2026-10-14), so its messages say the same; today's page (and today's
    // desktop form, which the mix never replaces) keeps its words.
    const guideForm = !isDesktop && isDesignMixOn("guideMethod");
    let accountErrorType: string | null = null;
    methodSaveAttemptRef.current += 1;
    setSuccessMsg("");

    let draft: PayoutMethodDraft | null = null;

    if (createTab === "promptpay") {
      const normalizedCode = normalizeDigitPayoutAccountInput(ppCode);
      if (!normalizedCode) {
        errs.push(tc("PromptPay phone/ID is required."));
        accountErrorType = "required";
      } else if (!isDigitPayoutAccountInput(normalizedCode)) {
        errs.push(tc("Account number must contain digits only."));
        accountErrorType = "invalid_format";
      }
      if (!ppThaiName.trim())
        errs.push(
          guideForm
            ? tc("Thai account name is required.")
            : tc("Thai owner name is required."),
        );
      if (!ppEnglishName.trim())
        errs.push(
          guideForm
            ? tc("English account name is required.")
            : tc("English owner name is required."),
        );

      // Shape rules come from @gogocash/contracts so the client cannot accept
      // what the API rejects. The previous `length < 9` phone rule accepted a
      // 25-digit "phone", and disagreed with the account-setup flow's own
      // isThaiMobileValid on the same number.
      if (!accountErrorType && ppIdType === "phone") {
        const canonical = canonicalThaiMobile(normalizedCode);
        if (canonical.length !== 10 || !canonical.startsWith("0")) {
          errs.push(tc("Enter a valid Thai mobile number."));
          accountErrorType = "invalid_length";
        }
      }
      if (
        !accountErrorType &&
        ppIdType === "citizen" &&
        normalizedCode.length !== 13
      ) {
        errs.push(tc("PromptPay Citizen ID must be exactly 13 digits."));
        accountErrorType = "invalid_length";
      }

      if (errs.length === 0) {
        draft = {
          type: "promptpay",
          bankName: `PromptPay (${ppIdType === "phone" ? "Phone" : "Citizen ID"})`,
          accountNo: normalizedCode,
          accountName: formatBilingualAccountName(ppThaiName, ppEnglishName),
          isDefault: ppIsDefault,
        };
      }
    } else if (createTab === "bank") {
      const normalizedAccountNo =
        normalizeDigitPayoutAccountInput(bankAccountNo);
      if (!bankName.trim()) errs.push(tc("Bank selection is required."));
      if (!normalizedAccountNo) {
        errs.push(tc("Account number is required."));
        accountErrorType = "required";
      } else if (!isDigitPayoutAccountInput(normalizedAccountNo)) {
        errs.push(tc("Account number must contain digits only."));
        accountErrorType = "invalid_format";
      } else if (
        normalizedAccountNo.length < PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS ||
        normalizedAccountNo.length > PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS
      ) {
        // Bounds shared with the API, so the client cannot submit something
        // the server will reject once enforcement is on. The message is a
        // STATIC literal: tc() resolves Thai by looking up the English text
        // itself, so an interpolated string could never match a catalog key.
        errs.push(tc("Account number must be 4-20 digits."));
        accountErrorType = "invalid_length";
      }
      if (!bankAccountName.trim())
        errs.push(
          guideForm
            ? tc("Thai account name is required.")
            : tc("Account name is required."),
        );
      if (!bankEnglishName.trim())
        errs.push(
          guideForm
            ? tc("English account name is required.")
            : tc("English owner name is required."),
        );

      if (errs.length === 0) {
        draft = {
          type: "bank",
          bankName,
          accountNo: normalizedAccountNo,
          accountName: formatBilingualAccountName(
            bankAccountName,
            bankEnglishName,
          ),
          isDefault: bankIsDefault,
        };
      }
    } else if (createTab === "crypto") {
      if (!cryptoAddress.trim())
        errs.push(tc("Crypto wallet address is required."));

      const ethRegex = /^0x[a-fA-F0-9]{40}$/;
      if (cryptoAddress.trim() && !ethRegex.test(cryptoAddress.trim())) {
        errs.push(
          tc(
            "Must be a valid EVM address (e.g. 0x followed by 40 hex characters).",
          ),
        );
      }

      if (errs.length === 0) {
        draft = {
          type: "crypto",
          bankName: "Crypto Wallet",
          accountNo: cryptoAddress.trim(),
          accountName: "Crypto Wallet",
          isDefault: cryptoIsDefault,
        };
      }
    }

    if (errs.length > 0) {
      if (accountErrorType) {
        trackWithdrawFormError(null, {
          fieldName: "payout_account",
          errorType: accountErrorType,
          attemptNumber: methodSaveAttemptRef.current,
        });
      }
      setErrors(errs);
      return;
    }

    if (!draft) {
      return;
    }

    void (async () => {
      try {
        if (env.accountDataSource === "backend") {
          const sessionStore = await getSharedSessionStore();
          const ownerIdentity = formOwnerRef.current;
          if (
            !sessionStore ||
            !ownerIdentity ||
            !mobileSessionMatchesIdentity(
              await sessionStore.getSession(),
              ownerIdentity,
            )
          ) {
            throw new Error(
              "The signed-in account changed before saving the payout method.",
            );
          }
        }
        await saveMethod(draft, isEditingMethod ? editMethodId : undefined);
        if (env.accountDataSource === "backend") {
          const sessionStore = await getSharedSessionStore();
          const ownerIdentity = formOwnerRef.current;
          if (
            !sessionStore ||
            !ownerIdentity ||
            !mobileSessionMatchesIdentity(
              await sessionStore.getSession(),
              ownerIdentity,
            )
          ) {
            throw new Error(
              "The signed-in account changed during payout-method save.",
            );
          }
        }
        setSuccessMsg(
          tc(
            isEditingMethod
              ? "Payout method updated successfully!"
              : "Payout method saved successfully!",
          ),
        );
        setErrors([]);

        setPpCode("");
        setPpThaiName("");
        setPpEnglishName("");
        setBankName("");
        setBankAccountNo("");
        setBankAccountName("");
        setBankEnglishName("");
        setCryptoAddress("");

        if (fromNewMember) {
          setNewMemberSaved(true);
        } else {
          setTimeout(() => {
            router.push("/method");
          }, 1000);
        }
      } catch (error) {
        haptics.error();
        const isDuplicateMethod = isDuplicateWithdrawMethodError(error);
        const isClientAccountValidation =
          error instanceof PayoutAccountValidationError;
        // usePayoutMethods already offered any remediation dialog; a refused
        // device is an expected outcome, not a crash.
        const isIntegrityRefusal = isPlayIntegrityRefusal(error);
        // Expected product outcomes stay out of Error Tracking while retaining
        // low-cardinality, PII-free form analytics.
        if (isDuplicateMethod || isClientAccountValidation) {
          trackWithdrawFormError(null, {
            fieldName: "payout_account",
            errorType: isDuplicateMethod
              ? "duplicate_method"
              : error.reason === "digits_only"
                ? "invalid_format"
                : "invalid_payout_account",
            attemptNumber: methodSaveAttemptRef.current,
          });
        }
        // #3041 — same verdict as the withdraw path: a planned window.
        if (
          !isDuplicateMethod &&
          !isClientAccountValidation &&
          !isIntegrityRefusal &&
          !isMaintenanceError(error)
        ) {
          captureHandledException(error, {
            surface: "CustomerMoneyActionScreen.saveMethod",
          });
        }
        setErrors([
          tc(
            isDuplicateMethod
              ? WITHDRAW_METHOD_DUPLICATE_MESSAGE
              : (playIntegrityErrorCopy(error) ??
                  userErrorMessageFromUnknown(
                    error,
                    toastErrorMessages.saveWithdrawalMethodFailed,
                  )),
          ),
        ]);
      }
    })();
  };

  const handleApplyCoupon = () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) {
      setCouponError(tc("Enter a coupon code."));
      return;
    }
    if (Number.isNaN(parsedWithdrawAmount) || parsedWithdrawAmount <= 0) {
      setCouponError(tc("Enter a withdrawal amount first."));
      return;
    }

    const startedGeneration = nextCouponApplyGeneration(
      couponApplyGenerationRef.current,
    );
    couponApplyGenerationRef.current = startedGeneration;

    if (env.accountDataSource !== "backend") {
      // Fixtures: treat any code as a full fee waiver for demo.
      if (
        !shouldAcceptCouponPreview(
          startedGeneration,
          couponApplyGenerationRef.current,
        )
      ) {
        return;
      }
      const preview = localWithdrawFeePreview({
        amount: parsedWithdrawAmount,
        availableBalance: knownBalance,
        baseFee: withdrawFee,
        minWithdraw,
        discount: withdrawFee,
      });
      if ("ok" in preview) {
        setCouponError(tc("Enter a valid withdrawal amount first."));
        return;
      }
      setAppliedCouponCode(code);
      setAppliedFeePreview({ ...preview, coupon: { code, name: code } });
      setCouponError(null);
      return;
    }

    setCouponApplying(true);
    void (async () => {
      try {
        const sessionStore = await getSharedSessionStore();
        const activeSession = await sessionStore?.getSession();
        const requestIdentity = formOwnerRef.current;
        if (
          !sessionStore ||
          !requestIdentity ||
          !mobileSessionMatchesIdentity(activeSession, requestIdentity)
        ) {
          throw new Error("No authenticated mobile session is available.");
        }
        const client = await getSharedMobileApiClient(env.apiUrl);
        if (!client) {
          throw new Error("No mobile session store is available.");
        }
        const withdrawApi = createWithdrawApi(client, requestIdentity);
        const preview = await withdrawApi.previewFee({
          amount: parsedWithdrawAmount,
          couponCode: code,
        });
        if (
          !mobileSessionMatchesIdentity(
            await sessionStore.getSession(),
            requestIdentity,
          )
        ) {
          throw new Error(
            "The signed-in account changed before coupon confirmation.",
          );
        }
        if (
          !shouldAcceptCouponPreview(
            startedGeneration,
            couponApplyGenerationRef.current,
          )
        ) {
          return;
        }
        const canonicalCode = preview.coupon?.code ?? code;
        setAppliedCouponCode(canonicalCode);
        setCouponInput(canonicalCode);
        setAppliedFeePreview(preview);
        setCouponError(null);
      } catch (error) {
        if (
          !shouldAcceptCouponPreview(
            startedGeneration,
            couponApplyGenerationRef.current,
          )
        ) {
          return;
        }
        setAppliedCouponCode(null);
        setAppliedFeePreview(null);
        setCouponError(
          tc(
            error instanceof ApiError &&
              error.status >= 400 &&
              error.status < 500 &&
              error.message.trim()
              ? error.message
              : userErrorMessageFromUnknown(
                  error,
                  toastErrorMessages.requestFailed,
                ),
          ),
        );
      } finally {
        if (
          shouldAcceptCouponPreview(
            startedGeneration,
            couponApplyGenerationRef.current,
          )
        ) {
          setCouponApplying(false);
        }
      }
    })();
  };

  const handleRemoveCoupon = () => {
    couponApplyGenerationRef.current = nextCouponApplyGeneration(
      couponApplyGenerationRef.current,
    );
    setCouponApplying(false);
    setAppliedCouponCode(null);
    setAppliedFeePreview(null);
    setCouponInput("");
    setCouponError(null);
  };

  // Amount change invalidates applied + in-flight coupon previews — force re-Apply
  // so a late preview for the old amount cannot stick after the user edits.
  useEffect(() => {
    couponApplyGenerationRef.current = nextCouponApplyGeneration(
      couponApplyGenerationRef.current,
    );
    setCouponApplying(false);
    if (!appliedCouponCode) {
      setAppliedFeePreview(null);
      return;
    }
    setAppliedCouponCode(null);
    setAppliedFeePreview(null);
    // Design B re-uses a handed-over code on its own (below), so nothing to ask.
    setCouponError(
      guideWithdraw && appliedCouponCode.toUpperCase() === arrivedCouponCode
        ? null
        : tc("Amount changed — re-apply your coupon code."),
    );
  }, [withdrawAmount]); // eslint-disable-line react-hooks/exhaustive-deps -- intentional: only amount edits clear coupon

  // Design B (owner, 2026-10-14): a code handed over by the coupon page uses
  // itself once the amount is one the page accepts, and again after each
  // amount change. A code the member typed still waits for Apply.
  const arrivedCouponReady =
    guideWithdraw &&
    arrivedCouponCode !== null &&
    couponInput.trim().toUpperCase() === arrivedCouponCode &&
    localFeePreview !== null &&
    appliedCouponCode === null;
  useEffect(() => {
    if (!arrivedCouponReady) return;
    const timer = setTimeout(handleApplyCoupon, ARRIVED_COUPON_DELAY_MS);
    return () => clearTimeout(timer);
  }, [arrivedCouponReady, withdrawAmount]); // eslint-disable-line react-hooks/exhaustive-deps -- handleApplyCoupon is rebuilt each render; a failed try must not re-arm itself

  /**
   * The checks a Withdraw tap runs before anything is sent: refusals buzz,
   * report and show their message exactly as before. Design B's "Next" runs
   * the same checks before its check sheet.
   */
  const checkWithdrawAttempt = () => {
    const miniPayAddress = miniPayWithdrawAddress.trim();
    const miniPayReady =
      isMiniPayWithdraw && /^0x[a-fA-F0-9]{40}$/i.test(miniPayAddress);
    const decisionBalance = isMiniPayWithdraw
      ? knownBalanceUsd
      : displayBalance;
    const decisionMin = isMiniPayWithdraw ? 0.01 : effectiveMinWithdraw;
    const decision = evaluateWithdraw(
      withdrawAmount,
      decisionBalance,
      isMiniPayWithdraw ? miniPayReady : !!selectedMethod,
      !!successMsg,
      decisionMin,
      isMiniPayWithdraw ? manualCurrency : "THB",
    );
    if (!decision.ok) {
      // error === null means "already submitted" — silently ignore the repeat tap (no buzz).
      if (decision.error) {
        if (decision.error === WITHDRAW_METHOD_REQUIRED_MESSAGE) {
          setWithdrawMethodValidationAttempted(true);
        }
        // Error buzz on a rejected attempt (invalid amount / insufficient / no method).
        haptics.error();
        withdrawFormAttemptRef.current += 1;
        const telemetry = mapWithdrawFormError(decision.error);
        if (telemetry) {
          trackWithdrawFormError(null, {
            fieldName: telemetry.field_name,
            errorType: telemetry.error_type,
            attemptNumber: withdrawFormAttemptRef.current,
          });
          if (telemetry.block_reason) {
            const parsed = parseWithdrawAmount(withdrawAmount);
            trackWithdrawBlocked(null, {
              blockReason: telemetry.block_reason,
              amount: Number.isNaN(parsed) ? undefined : parsed,
            });
          }
        }
        // Interpolate the {min} placeholder AFTER translation so the localized copy shows the real
        // floor; a no-op for errors without the placeholder.
        const minLabel = isMiniPayWithdraw
          ? `${decisionMin.toFixed(2)} ${manualCurrency}`
          : `${formatThb(effectiveMinWithdraw)} THB`;
        setErrors([
          tc(decision.error)
            .replace("{min} THB", minLabel)
            .replace("{min}", minLabel),
        ]);
      }
    }
    return { decision, miniPayAddress };
  };

  // What design B's "request sent" page shows, taken when the server (or a
  // fixtures build, with no id) accepts the withdrawal.
  const recordGuideReceipt = (amount: number, method: PayoutMethod, id: string | null) =>
    setGuideReceipt({
      amount,
      at: Date.now(),
      fee: displayFee,
      id,
      method,
      myCashback: includeMyCashbackNow ? myCashbackIncludedTHB : 0,
      receive: youWillReceive,
    });

  const handleWithdraw = () => {
    const { decision, miniPayAddress } = checkWithdrawAttempt();
    if (!decision.ok) return;
    if (!isMiniPayWithdraw && !selectedMethod) {
      return;
    }

    if (env.accountDataSource === "backend") {
      setWithdrawing(true);
      void (async () => {
        let integrity: PlayIntegrityHeaders | undefined;
        try {
          const sessionStore = await getSharedSessionStore();
          if (!sessionStore) {
            throw new Error("No mobile session store is available.");
          }
          const activeSession = await sessionStore.getSession();
          const requestIdentity = formOwnerRef.current;
          if (
            !requestIdentity ||
            !mobileSessionMatchesIdentity(activeSession, requestIdentity)
          ) {
            throw new Error("No authenticated mobile session is available.");
          }
          const userScope = resolveWithdrawCommandUserScope(activeSession);
          const client = await getSharedMobileApiClient(env.apiUrl);
          if (!client) {
            throw new Error("No mobile session store is available.");
          }
          const withdrawApi = createWithdrawApi(client, requestIdentity);

          if (isMiniPayWithdraw) {
            const effect = JSON.stringify({
              address: miniPayAddress.trim().toLowerCase(),
              amount: decision.amount,
              currency: manualCurrency,
              method: "minipay_manual",
            });
            const effectFingerprint = fingerprintWithdrawEffect(effect);
            const persistedCommand = await readPendingWithdrawCommand(
              userScope,
              effectFingerprint,
            );
            const inMemoryCommand = withdrawCommandRef.current;
            const previousCommand =
              inMemoryCommand?.effectFingerprint === effectFingerprint &&
              inMemoryCommand.userScope === userScope
                ? inMemoryCommand
                : persistedCommand;
            const candidateKey =
              previousCommand?.effectFingerprint === effectFingerprint &&
              previousCommand.userScope === userScope
                ? previousCommand.key
                : secureRandomUUID();
            const command = await writePendingWithdrawCommand({
              effectFingerprint,
              key: candidateKey,
              userScope,
            });
            withdrawCommandRef.current = command;

            // Stablecoin-only markets use this rail on native Android too, so
            // it is attested like bank transfer: a fresh challenge per attempt,
            // bound to this command's Idempotency-Key. No headers on web/iOS.
            integrity = await getPlayIntegrityHeaders({
              action: "withdraw.manual",
              idempotencyKey: command.key,
              post: playIntegrityChallengePost(client, requestIdentity),
            });

            const submitScope = resolveWithdrawCommandUserScope(
              await sessionStore.getSession(),
            );
            if (submitScope !== userScope) {
              throw new Error(
                "The signed-in account changed before withdrawal submission.",
              );
            }

            const confirmation = await withdrawApi.requestManual(
              {
                address: miniPayAddress,
                amount: decision.amount,
                currency: manualCurrency,
              },
              command.key,
              integrity.headers,
            );
            if (
              !mobileSessionMatchesIdentity(
                await sessionStore.getSession(),
                requestIdentity,
              )
            ) {
              throw new Error(
                "The signed-in account changed before withdrawal confirmation.",
              );
            }
            if (!isConfirmedWithdrawSubmission(confirmation)) {
              throw new Error(
                "The withdrawal API returned an invalid confirmation.",
              );
            }
            await clearPendingWithdrawCommand(
              userScope,
              effectFingerprint,
              command.key,
            );
            withdrawCommandRef.current = null;
            haptics.success();
            setErrors([]);
            await invalidateCustomerWalletQueries(queryClient);
            // No client producer for withdraw_requested / cashback_withdraw_success:
            // those are server-owned money events (the API emits
            // `withdrawal.requested` from createManualWithdrawRequest). Firing them
            // here too would double-count every MiniPay withdrawal. Pinned by
            // analytics-intent-wiring.test.ts.
            setSuccessMsg(
              tc(
                "Cashback withdrawal of {amount} {currency} to MiniPay submitted successfully!",
              )
                .replace("{amount}", decision.amount.toFixed(2))
                .replace("{currency}", manualCurrency),
            );
            return;
          }

          if (!selectedMethod) {
            return;
          }
          const effect = JSON.stringify({
            accountName: selectedMethod.accountName.trim(),
            accountNumber: selectedMethod.accountNo.trim(),
            amount: decision.amount,
            bankName: selectedMethod.bankName.trim(),
            couponCode: appliedCouponCode ?? null,
            includeMyCashback: includeMyCashbackNow && myCashbackIncludedTHB > 0,
          });
          const effectFingerprint = fingerprintWithdrawEffect(effect);
          const persistedCommand = await readPendingWithdrawCommand(
            userScope,
            effectFingerprint,
          );
          const inMemoryCommand = withdrawCommandRef.current;
          const previousCommand =
            inMemoryCommand?.effectFingerprint === effectFingerprint &&
            inMemoryCommand.userScope === userScope
              ? inMemoryCommand
              : persistedCommand;
          const candidateKey =
            previousCommand?.effectFingerprint === effectFingerprint &&
            previousCommand.userScope === userScope
              ? previousCommand.key
              : secureRandomUUID();
          const command = await writePendingWithdrawCommand({
            effectFingerprint,
            key: candidateKey,
            userScope,
          });
          const idempotencyKey = command.key;
          withdrawCommandRef.current = command;

          // A fresh single-use Play Integrity challenge for every attempt,
          // bound to this command's Idempotency-Key (a retry of the same
          // command still needs a new nonce). Resolves to no headers off
          // Android, on binaries without the bridge, or with the API mode off.
          integrity = await getPlayIntegrityHeaders({
            action: "withdraw.bank_transfer",
            idempotencyKey,
            post: playIntegrityChallengePost(client, requestIdentity),
          });

          // Avoid submitting a command prepared for account A if logout/login
          // happened while persistent storage was being written.
          const submitScope = resolveWithdrawCommandUserScope(
            await sessionStore.getSession(),
          );
          if (submitScope !== userScope) {
            throw new Error(
              "The signed-in account changed before withdrawal submission.",
            );
          }

          const confirmation = await withdrawApi.submitBankTransfer(
            {
              accountName: selectedMethod.accountName,
              accountNumber: selectedMethod.accountNo,
              amountNet: decision.amount,
              bankName: selectedMethod.bankName,
              couponCode: appliedCouponCode ?? undefined,
              includeMyCashback: includeMyCashbackNow && myCashbackIncludedTHB > 0,
            },
            idempotencyKey,
            integrity.headers,
          );
          if (
            !mobileSessionMatchesIdentity(
              await sessionStore.getSession(),
              requestIdentity,
            )
          ) {
            throw new Error(
              "The signed-in account changed before withdrawal confirmation.",
            );
          }
          if (!isConfirmedWithdrawSubmission(confirmation)) {
            throw new Error(
              "The withdrawal API returned an invalid confirmation.",
            );
          }
          await clearPendingWithdrawCommand(
            userScope,
            effectFingerprint,
            idempotencyKey,
          );
          withdrawCommandRef.current = null;
          haptics.success();
          setErrors([]);
          await invalidateCustomerWalletQueries(queryClient);
          // withdraw_requested + cashback_withdraw_success are server-owned
          // (API withdraw.service). Do not dual-emit from the client confirm path.
          setSuccessMsg(
            tc(
              "Cashback withdrawal of {amount} THB to {bank} submitted successfully!",
            )
              .replace("{amount}", decision.amount.toFixed(2))
              .replace("{bank}", selectedMethod.bankName),
          );
          recordGuideReceipt(decision.amount, selectedMethod, withdrawConfirmationId(confirmation));
        } catch (error) {
          // #1351: our stored idempotency key is bound to a withdrawal the
          // server has already settled, so it can never be replayed again. Drop
          // it here — the key is keyed by the withdrawal EFFECT, so keeping it
          // would make every future withdrawal of this same amount to this same
          // account fail with the same conflict, permanently. Clearing lets the
          // next attempt mint a fresh key and go through.
          const staleCommand = withdrawCommandRef.current;
          if (isStaleWithdrawCommandError(error) && staleCommand) {
            // The ref is assigned immediately before the request, so on a 409
            // it is always the command the server just refused.
            await clearPendingWithdrawCommand(
              staleCommand.userScope,
              staleCommand.effectFingerprint,
              staleCommand.key,
            ).catch(() => {
              // Best effort: a storage failure must not mask the API error the
              // customer needs to see below.
            });
            withdrawCommandRef.current = null;
          }
          haptics.error();
          if (isPlayIntegrityRefusal(error)) {
            // Let Play offer its fix (update Play services, close a
            // screen-capturing app, …) before the copy below explains it.
            await maybeShowPlayIntegrityRemediation(error, integrity);
          }
          const catalogCopy =
            userCopyForWithdrawFailure(error) ?? playIntegrityErrorCopy(error);
          const telemetry = catalogCopy
            ? mapWithdrawFormError(catalogCopy)
            : null;
          if (telemetry?.block_reason) {
            withdrawFormAttemptRef.current += 1;
            trackWithdrawFormError(null, {
              fieldName: telemetry.field_name,
              errorType: telemetry.error_type,
              attemptNumber: withdrawFormAttemptRef.current,
            });
            trackWithdrawBlocked(null, {
              blockReason: telemetry.block_reason,
              amount: decision.amount,
            });
          } else {
            trackWithdrawFailed(null, {
              failureReason: mapWithdrawClientFailure(error),
              amount: decision.amount,
              retryEligible: true,
            });
          }
          // Expected 4xx / client-guard outcomes stay out of Error Tracking;
          // the funnel telemetry above still records them.
          if (!isExpectedWithdrawOutcome(error)) {
            captureHandledException(error, {
              surface: "CustomerMoneyActionScreen.withdraw",
              // Money path: a payout backend outage must be separable from a
              // member who lost signal mid-submit. Without this both land in
              // the same minified-frame issue.
              $exception_fingerprint: `withdraw_failed:${classifyClientError(error)}`,
            });
          }
          // #3041 — a maintenance refusal is never uncertain: the server
          // refused before writing, whatever words its message happens to use.
          const uncertainNetworkFailure =
            !catalogCopy &&
            !isMaintenanceError(error) &&
            mapWithdrawClientFailure(error) ===
              WITHDRAW_CLIENT_FAILURE_REASON.NETWORK;
          setErrors([
            tc(
              uncertainNetworkFailure
                ? withdrawUncertainCopy
                : (catalogCopy ??
                    userErrorMessageFromUnknown(
                      error,
                      toastErrorMessages.withdrawalFailed,
                    )),
            ),
          ]);
        } finally {
          setWithdrawing(false);
        }
      })();
      return;
    }

    // Success haptic on a confirmed withdrawal, then commit the deduction + receipt.
    // Fixtures mode must NOT emit cashback_withdraw_success — only the
    // backend-confirmed path above may fire Ads conversion events.
    // Client withdraw_requested is also backend-only (honest request funnel).
    if (isMiniPayWithdraw) {
      haptics.success();
      setErrors([]);
      setFixturesWithdrawn((current) => current + decision.amount);
      setSuccessMsg(
        tc(
          "Cashback withdrawal of {amount} {currency} to MiniPay submitted successfully!",
        )
          .replace("{amount}", decision.amount.toFixed(2))
          .replace("{currency}", manualCurrency),
      );
      return;
    }
    if (!selectedMethod) {
      return;
    }
    haptics.success();
    setErrors([]);
    setFixturesWithdrawn((current) => current + decision.amount);
    setSuccessMsg(
      tc(
        "Cashback withdrawal of {amount} THB to {bank} submitted successfully!",
      )
        .replace("{amount}", decision.amount.toFixed(2))
        .replace("{bank}", selectedMethod.bankName),
    );
    recordGuideReceipt(decision.amount, selectedMethod, null);
  };

  // Withdraw renders inside the desktop profile shell so it appears as a "My Wallet"
  // subpage — the persistent left rail/submenu on desktop (web parity with the
  // SubPage(showSubMenu) wrapper). Other money-action modes keep the standalone
  // phone-frame + keyboard-aware scroll.
  if (mode === "withdraw") {
    // Design B keeps its "request sent" page even if the wallet refetch after
    // the withdrawal fails; before that, loading and errors keep today's frame.
    if (guideWithdraw && (guideReceipt || !blockWithdrawForm)) {
      return (
        <WithdrawGuide
          amount={withdrawAmount}
          amountProblem={withdrawAmountProblem}
          available={displayBalance}
          baseFee={withdrawFee}
          coupon={{
            applied: appliedCouponCode,
            applying: couponApplying,
            discount: displayDiscount,
            error: couponError,
            input: couponInput,
            onApply: handleApplyCoupon,
            onChange: (value) => {
              setCouponInput(value);
              if (couponError) setCouponError(null);
            },
            onRemove: handleRemoveCoupon,
          }}
          errors={errors}
          fee={displayFee}
          hasMyCashback={(linkedMyCashbackTHB ?? 0) > 0}
          mcbFloor={MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB}
          methods={methods}
          minimum={effectiveMinWithdraw}
          myCashback={myCashbackIncludedTHB}
          onAddMethod={() => router.push("/method/create" as never)}
          onBack={goBackToOrigin}
          onBackToWallet={() => router.replace("/wallet" as never)}
          onChangeAmount={setWithdrawAmount}
          onConfirm={handleWithdraw}
          onHistory={() =>
            router.replace({
              params: { tab: "withdraw" },
              pathname: "/wallet/transactions",
            } as never)
          }
          onManageMethods={() => router.push("/method" as never)}
          onNext={() => {
            const accepted = checkWithdrawAttempt().decision.ok;
            if (accepted) setErrors([]);
            return accepted;
          }}
          onSelectMethod={(methodId) => {
            setSelectedMethodId(methodId);
            clearWithdrawMethodValidation();
          }}
          receipt={guideReceipt}
          receive={youWillReceive}
          selectedMethodId={selectedMethodId}
          withdrawing={withdrawing}
        />
      );
    }
    if (blockWithdrawForm) {
      const blockedBody = (
        <View style={styles.sectionWrap}>
          {/* Phone reads the page name from the frame's back row. Desktop has no back
              row — the persistent rail navigates — so it keeps the heading. */}
          {isDesktop ? <WithdrawScreenTitle /> : null}
          <CustomerAccountResourceState
            embedded
            loadingSkeleton={<WalletSkeleton />}
            resource={walletResource}
            resourceLabel="wallet"
          />
        </View>
      );

      if (isDesktop) {
        return (
          <AccountPageShell
            activeRouteId="wallet"
            showProfileRail
            showTitle={false}
            title={tc(withdrawCopy.screenTitle)}
          >
            {blockedBody}
          </AccountPageShell>
        );
      }

      // The blocked state needs the back row MORE than the form does: a member who
      // cannot withdraw yet would otherwise be on a page with no way out.
      return (
        <ProfileSubPageFrame
          activeRouteId="wallet"
          onBackPress={goBackToOrigin}
          title={tc(withdrawCopy.screenTitle)}
        >
          {blockedBody}
        </ProfileSubPageFrame>
      );
    }

    const withdrawBody = (
      <View style={styles.sectionWrap}>
        {/* Phone reads the page name from the frame's back row; desktop has no back
          row — the persistent rail navigates — so it keeps the heading. */}
        {isDesktop ? <WithdrawScreenTitle /> : null}

        <View style={styles.withdrawCard}>
          <WithdrawCardHeader
            helpOpen={helpOpen}
            onToggleHelp={() => setHelpOpen((isOpen) => !isOpen)}
          />

          <View style={styles.innerSection}>
            <WithdrawAmountField
              displayBalance={displayBalance}
              onChangeAmount={setWithdrawAmount}
              withdrawAmount={withdrawAmount}
              withdrawAmountProblem={withdrawAmountProblem}
            />

            {showMyCashbackToggle ? (
              <WithdrawMyCashbackToggle
                includeMyCashback={includeMyCashback}
                linkedMyCashbackTHB={linkedMyCashbackTHB}
                myCashbackInclusionBlocker={myCashbackInclusionBlocker}
                onToggle={() => setIncludeMyCashback((on) => !on)}
                stackMyCashbackToggle={stackMyCashbackToggle}
              />
            ) : null}

            {/* Withdrawal method + bank selectors */}
            <WithdrawMethodField
              effectiveMinWithdraw={effectiveMinWithdraw}
              isMiniPayWithdraw={isMiniPayWithdraw}
              knownBalanceUsd={knownBalanceUsd}
              manualCurrency={manualCurrency}
              methods={methods}
              miniPayWithdrawAddress={miniPayWithdrawAddress}
              minipayRuntime={minipayRuntime}
              onChangeMiniPayAddress={setMiniPayWithdrawAddress}
              onSelectBank={(methodId) => {
                setSelectedMethodId(methodId);
                clearWithdrawMethodValidation();
              }}
              onSelectManualCurrency={(currency) => setManualCurrency(currency)}
              solanaWalletListed={solanaWithdraw.listed}
              onSelectMethod={(method) => {
                trackWithdrawMethodSelected(null, {
                  method,
                  isFirstTime: methods.length === 0,
                });
                if (method === withdrawMethod) return;
                couponApplyGenerationRef.current = nextCouponApplyGeneration(
                  couponApplyGenerationRef.current,
                );
                setCouponApplying(false);
                if (appliedCouponCode) {
                  setCouponError(
                    tc(
                      "Withdrawal method changed — re-apply your coupon code.",
                    ),
                  );
                }
                setAppliedCouponCode(null);
                setAppliedFeePreview(null);
                setWithdrawMethod(method);
              }}
              selectedMethodId={selectedMethodId}
              withdrawMethod={withdrawMethod}
              withdrawMethodValidationAttempted={
                withdrawMethodValidationAttempted
              }
            />

            {isSolanaWithdraw && solanaWithdraw.config ? (
              <SolanaWalletWithdrawPanel
                amount={withdrawAmount}
                config={solanaWithdraw.config}
                {...solanaWithdraw.panelProps}
              />
            ) : (
            <>
            <WithdrawCouponCard
              appliedCouponCode={appliedCouponCode}
              couponApplying={couponApplying}
              couponError={couponError}
              couponFocused={couponFocused}
              couponInput={couponInput}
              displayDiscount={displayDiscount}
              onApplyCoupon={handleApplyCoupon}
              onBlurCoupon={() => setCouponFocused(false)}
              onChangeCoupon={(value) => {
                setCouponInput(value);
                if (couponError) setCouponError(null);
              }}
              onFocusCoupon={() => setCouponFocused(true)}
              onRemoveCoupon={handleRemoveCoupon}
              stackCouponField={stackCouponField}
            />

            {/* Total Withdrawal Amount breakdown */}
            <WithdrawTotals
              activeGoGoPassWaiver={activeGoGoPassWaiver}
              displayBaseFee={displayBaseFee}
              displayDiscount={displayDiscount}
              displayFee={displayFee}
              gogoPassWaiverLabel={gogoPassWaiverLabel}
              myCashbackIncludedTHB={myCashbackIncludedTHB}
              parsedWithdrawAmount={parsedWithdrawAmount}
              youWillReceive={youWillReceive}
            />
            </>
            )}
          </View>

          {/* Notifications */}
          <MoneyActionNotices errors={errors} successMsg={successMsg} />

          {/* Founder call 2026-08-13: Withdraw alone. The "Back to Wallet" button beside
              it is gone — the frame's back row at the top of the page is the exit, and two
              of them a screen apart read as two destinations. */}
          {isSolanaWithdraw ? null : (
          <View style={styles.withdrawActions}>
            <Pressable
              accessibilityRole="button"
              disabled={!!successMsg || withdrawing}
              onPress={handleWithdraw}
              style={[
                styles.withdrawPrimary,
                successMsg ? styles.primaryActionDisabled : null,
              ]}
            >
              <Text style={styles.withdrawPrimaryText}>
                {tc(withdrawCopy.withdrawCta)}
              </Text>
            </Pressable>
          </View>
          )}
        </View>
        {/* Owner placement 2026-08-15, and BELOW the withdraw card rather than inside it:
            a member who finds less here than they expected is the one who needs the
            missing-order route, but nothing may sit between the amount and its own
            submit button. */}
        {/* GoGoPass withdrawal-fee moment (brief section 2, slice B4). Below the
            card for the same reason as the shortcut: nothing sits between the
            amount and its submit button. Inline and dismissible, never a gate. */}
        {gogoPassMomentMounted && !isSolanaWithdraw ? (
          <GoGoPassWithdrawMoment
            amountSatang={withdrawAmountSatang}
            baseFeeSatang={
              localFeePreview ? toThbMinorUnits(localFeePreview.base_fee) : null
            }
            couponApplied={appliedCouponCode !== null}
            currency={isMiniPayWithdraw ? manualCurrency : "THB"}
            method={withdrawMethod}
            onWaiver={setGoGoPassWaiver}
          />
        ) : null}
        <ShortcutCardGroup cards={["missingOrders"]} />
      </View>
    );

    if (isDesktop) {
      return (
        <AccountPageShell
          activeRouteId="wallet"
          showProfileRail
          showTitle={false}
          title={tc(withdrawCopy.screenTitle)}
        >
          {withdrawBody}
        </AccountPageShell>
      );
    }

    return (
      <ProfileSubPageFrame
        activeRouteId="wallet"
        keyboardAware
        onBackPress={goBackToOrigin}
        title={tc(withdrawCopy.screenTitle)}
      >
        {withdrawBody}
      </ProfileSubPageFrame>
    );
  }

  const newMemberSavedSheet = fromNewMember ? (
    <NewMemberPayoutSaved
      onHome={() => router.replace("/" as never)}
      visible={newMemberSaved}
    />
  ) : null;

  const moneyActionBlocks = (
    <>
      {/* 1. LIST PAYMENT METHODS */}
      {mode === "method" ? <PayoutMethodList methods={methods} /> : null}

      {/* 2. CREATE PAYMENT METHOD */}
      {mode === "methodCreate" ? (
        <View style={styles.sectionWrap}>
          {/* Phone reads this name from the frame's back row; repeating it in the body
              would print the page title twice. Desktop has no back row (the persistent
              rail navigates), so it keeps the in-body heading. */}
          {isDesktop ? (
            <Text style={styles.infoTitle}>
              {tc(
                isEditingMethod
                  ? "Edit Withdrawal Method"
                  : "Add Payout Method",
              )}
            </Text>
          ) : null}

          {/* Form tabs — the locked section-tab strip (#2758), not a local copy. The
              set is market-driven (#1906). The payout TYPE is fixed at creation — the save
              path has never supported turning a bank method into a PromptPay one — so while
              editing the other types are shown but inert, and the member can still read
              which type this method is. */}
          <CustomerSectionTabs
            items={[
              ...(showBankPayoutTab
                ? [
                    {
                      id: "bank" as const,
                      icon: BankIcon,
                      label: tc("Bank"),
                      disabled: isEditingMethod,
                    },
                  ]
                : []),
              ...(showPromptPayPayoutTab
                ? [
                    {
                      id: "promptpay" as const,
                      icon: PhoneIcon,
                      label: "PromptPay",
                      disabled: isEditingMethod,
                    },
                  ]
                : []),
              ...(showCryptoPayoutTab
                ? [
                    {
                      id: "crypto" as const,
                      icon: CryptoIcon,
                      label: tc("Crypto"),
                      disabled: isEditingMethod,
                    },
                  ]
                : []),
            ]}
            onValueChange={(tab) => {
              setCreateTab(tab);
              setFocusedField(null);
            }}
            value={createTab}
          />

          {/* Notifications */}
          <MoneyActionNotices errors={errors} successMsg={successMsg} />

          {/* Tab Form Containers */}
          <View style={styles.formCard}>
            {createTab === "bank" ? (
              <BankPayoutForm
                bankAccountName={bankAccountName}
                bankAccountNo={bankAccountNo}
                bankEnglishName={bankEnglishName}
                bankIsDefault={bankIsDefault}
                bankName={bankName}
                focusedField={focusedField}
                onChangeBankAccountName={setBankAccountName}
                onChangeBankAccountNo={(value) =>
                  setBankAccountNo(normalizeDigitPayoutAccountInput(value))
                }
                onChangeBankEnglishName={setBankEnglishName}
                onChangeBankName={setBankName}
                onFocusField={setFocusedField}
                onToggleBankIsDefault={() => setBankIsDefault(!bankIsDefault)}
              />
            ) : null}

            {createTab === "promptpay" ? (
              <PromptPayPayoutForm
                focusedField={focusedField}
                onChangePpCode={(value) =>
                  setPpCode(normalizeDigitPayoutAccountInput(value))
                }
                onChangePpEnglishName={setPpEnglishName}
                onChangePpThaiName={setPpThaiName}
                onFocusField={setFocusedField}
                onSelectPpIdType={(idType) => setPpIdType(idType)}
                onTogglePpIsDefault={() => setPpIsDefault(!ppIsDefault)}
                ppCode={ppCode}
                ppEnglishName={ppEnglishName}
                ppIdType={ppIdType}
                ppIsDefault={ppIsDefault}
                ppThaiName={ppThaiName}
              />
            ) : null}

            {createTab === "crypto" ? (
              <CryptoPayoutForm
                cryptoAddress={cryptoAddress}
                cryptoIsDefault={cryptoIsDefault}
                focusedField={focusedField}
                onChangeCryptoAddress={setCryptoAddress}
                onFocusField={setFocusedField}
                onToggleCryptoIsDefault={() =>
                  setCryptoIsDefault(!cryptoIsDefault)
                }
              />
            ) : null}

            {/* Commit row INSIDE the card, right-aligned — the locked layout's shape
                (see ProfileInfoPanel's editActionsRow). The wide green button that used
                to sit below the card read as the page's only action and pushed the form
                off the fold. */}
            <PayoutMethodActions
              hasPayoutChanges={hasPayoutChanges}
              onCancel={goBackToOrigin}
              onSave={handleSaveMethod}
            />
          </View>
        </View>
      ) : null}

      {/* 3. Withdraw (mode="withdraw") early-returns above — the locked frame on phone,
          the profile shell on desktop — so it never reaches these blocks. */}

      {/* 4. MY CASHBACK VIEW */}
      {mode === "myCashback" ? (
        <MyCashbackOverview
          showFixtureSummary={shouldRenderMyCashbackFixtureSummary(
            env.accountDataSource,
          )}
        />
      ) : null}

      {/* Founder call 2026-08-13: this returns the member to WHERE THEY CAME FROM, not to
          a fixed page. Reached from the wallet, /method sent them somewhere they had not
          been. Kept alongside the frame's back row rather than replaced — it is the
          control members already use, and it sits where the eye lands after the form. */}
      {/* Add/Edit drops this: the frame's back row at the top of the page already
          returns the member to the list, and two identical exits a screen apart read as
          two different destinations. The remaining readers are `method` and `myCashback`,
          which have no back row yet, so removing it there would strand the member.
          (Withdraw never reaches here; its own Cancel/Withdraw pair is separate.) */}
      {mode === "methodCreate" ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={goBackToOrigin}
          style={styles.secondaryAction}
        >
          <Text style={styles.secondaryActionText}>{tc("Back to wallet")}</Text>
        </Pressable>
      )}
      {newMemberSavedSheet}
    </>
  );

  // Desktop: render the Add/Edit form as a profile sub-page (persistent rail) — web SubPage parity +
  // the /method list + withdraw. Mobile keeps the standalone phone-frame below (unchanged).
  if (mode === "methodCreate" && isDesktop) {
    return (
      <AccountPageShell
        activeRouteId="profile"
        showProfileRail
        showTitle={false}
        title={tc(webWithdrawMethodPage.title)}
      >
        <View style={styles.methodCreateDesktopWrap}>{moneyActionBlocks}</View>
      </AccountPageShell>
    );
  }

  // Local design mix (owner picked B, 2026-10-09): choose the kind, then fill
  // it; the bank comes from a list. Same state, rules and save as below.
  if (mode === "methodCreate" && isDesignMixOn("guideMethod")) {
    const defaultOf = {
      bank: [bankIsDefault, () => setBankIsDefault(!bankIsDefault)],
      promptpay: [ppIsDefault, () => setPpIsDefault(!ppIsDefault)],
      crypto: [cryptoIsDefault, () => setCryptoIsDefault(!cryptoIsDefault)],
    } as const;
    const [isDefault, onToggleDefault] = defaultOf[createTab];
    return (
      <MethodGuide
        bank={{
          name: bankName,
          onPickBank: setBankName,
          accountNo: bankAccountNo,
          onAccountNo: (value) =>
            setBankAccountNo(normalizeDigitPayoutAccountInput(value)),
          ownerTh: bankAccountName,
          onOwnerTh: setBankAccountName,
          ownerEn: bankEnglishName,
          onOwnerEn: setBankEnglishName,
        }}
        canSave={hasPayoutChanges}
        crypto={{ address: cryptoAddress, onAddress: setCryptoAddress }}
        editing={isEditingMethod}
        errors={errors}
        footer={newMemberSavedSheet}
        isDefault={isDefault}
        kind={createTab}
        kinds={payoutMethodTabs}
        onChooseKind={(tab) => {
          setCreateTab(tab);
          setErrors([]);
        }}
        onLeave={goBackToOrigin}
        onSave={handleSaveMethod}
        onToggleDefault={onToggleDefault}
        promptpay={{
          idType: ppIdType,
          onIdType: setPpIdType,
          code: ppCode,
          onCode: (value) => setPpCode(normalizeDigitPayoutAccountInput(value)),
          ownerTh: ppThaiName,
          onOwnerTh: setPpThaiName,
          ownerEn: ppEnglishName,
          onOwnerEn: setPpEnglishName,
        }}
        successText={successMsg}
      />
    );
  }

  // Phone: the locked sub-page layout (back row + white sheet + bottom nav), the same
  // frame Personal Information uses. Before this, add/edit returned a standalone
  // `phoneFrame` below — no back control at the top and no bottom nav at all, so a
  // member who opened this form dropped out of the app's chrome until they found the
  // button under the fold.
  if (mode === "methodCreate") {
    return (
      <ProfileSubPageFrame
        keyboardAware
        onBackPress={goBackToOrigin}
        title={tc(
          isEditingMethod ? "Edit Withdrawal Method" : "Add Payout Method",
        )}
      >
        {moneyActionBlocks}
      </ProfileSubPageFrame>
    );
  }

  return (
    <View style={styles.viewport}>
      <View style={styles.phoneFrame}>
        {/* A4 — KeyboardAwareScreen replaces the plain ScrollView so the numeric keyboard on the
            withdrawal-amount / method forms pushes content up instead of covering the focused
            field. It provides its own keyboard-avoiding ScrollView and forwards
            contentContainerStyle, so the existing page padding/layout is preserved (no-op on web). */}
        <KeyboardAwareScreen
          contentContainerStyle={[
            styles.page,
            { paddingTop: Math.max(spacing.md, insets.top + spacing.md) },
          ]}
        >
          {moneyActionBlocks}
          <CustomerDesktopFooterSlot
            innerPadding={spacing.md}
            style={styles.desktopFooter}
          />
        </KeyboardAwareScreen>
      </View>
    </View>
  );
}
