import { useQueryClient } from "@tanstack/react-query";
import { secureRandomUUID } from "@mobile/security/secureRandomId";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Landmark as BankIcon,
  Smartphone as PhoneIcon,
  Wallet as CryptoIcon,
  BadgePercent as CouponIcon,
  Plus as PlusIcon,
  Save as SaveIcon,
  AlertCircle as AlertIcon,
  CheckCircle2 as SuccessIcon,
  ChevronDown as ChevronDownIcon,
  HelpCircle as HelpIcon,
} from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import {
  resolvePayoutMethodTabs,
  type PayoutMethodTab,
} from "@mobile/api/backendIntegrationScope";
import { ApiError } from "@mobile/api/client";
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
import { paidOnlyNoticeFrom } from "@mobile/account/paidOnlyWithdrawNotice";
import { PaidOnlyWithdrawNotice } from "@mobile/components/PaidOnlyWithdrawNotice";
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
  MANUAL_WITHDRAW_CURRENCIES,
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
import {
  PAYOUT_WALLET_COPY,
  sendWithPayoutWalletProof,
} from "@mobile/withdraw/payoutWalletStepUp";
import { usePublicCountries } from "@mobile/i18n/usePublicCountries";
import { resolveWithdrawFeeAndMin } from "@mobile/withdraw/resolveWithdrawFeeAndMin";
import { isCheckWithdrawResponse, withdrawProcessingDaysLabel } from "@mobile/api/walletTypes";
import {
  hasWithdrawCurrencyPrecision,
  isWithdrawAmountAboveAvailableBalance,
  localWithdrawFeePreview,
} from "@mobile/withdraw/withdrawFeePreview";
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
  maskAccountNumber,
  normalizeDigitPayoutAccountInput,
  parseBilingualAccountName,
  PayoutAccountValidationError,
  type PayoutMethod,
} from "@mobile/withdraw/payoutMethodModel";
import {
  PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS,
  PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS,
  canonicalThaiMobile,
  cutMoney2,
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
import { isDesignMixOn } from "@mobile/design/designMix";
import { GUIDE_TOAST_COPY } from "@mobile/design/guide/guideToastCopy";
import { ToastContext } from "@mobile/hooks/useToast";
import {
  MethodGuide,
  useMethodGuideView,
} from "@mobile/screens/guide/method/MethodGuide";
import { NewMemberPayoutSaved } from "@mobile/screens/guide/newMember/NewMemberPayoutSaved";
import { NEW_MEMBER_SOURCE } from "@mobile/screens/guide/newMember/newMemberModel";
import { WithdrawGuide } from "@mobile/screens/guide/withdraw/WithdrawGuide";
import { useAddSignInStepUp } from "@mobile/screens/guide/profileInfo/useAddSignInStepUp";
import {
  withdrawConfirmationId,
  withdrawGuideMethods,
  type WithdrawGuideReceipt,
} from "@mobile/screens/guide/withdraw/withdrawGuideModel";

export { resolveWithdrawFeeAndMin } from "@mobile/withdraw/resolveWithdrawFeeAndMin";
export {
  resolveWithdrawAvailableBalance,
  resolveWithdrawAvailableBalanceUsd,
  shouldBlockWithdrawForm,
} from "@mobile/withdraw/withdrawWalletGate";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { playHaptic } from "@mobile/lib/hapticMoment";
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
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography, shadows } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";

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
const WITHDRAW_BELOW_MINIMUM_MESSAGE = "Minimum withdrawal is {min} THB.";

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
    return { ok: false, error: WITHDRAW_BELOW_MINIMUM_MESSAGE };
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
 */
function isExpectedWithdrawOutcome(error: unknown): boolean {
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

const withdrawCopy = {
  screenTitle: "Withdraw",
  cardHeading: "Withdraw your Cashback",
  amountLabel: "Enter Amount to Withdraw",
  availableLabel: "Available Amount",
  // Said the moment the amount becomes unusable, not after the customer
  // presses Withdraw and is bounced.
  amountAboveBalanceLabel: "You only have {amount} THB available",
  amountBelowMinimumLabel: "The minimum withdrawal is {amount} THB",
  methodLabel: "Withdrawal Method",
  bankTransfer: "Bank Transfer",
  bankPlaceholder: "Select your bank",
  minWithdrawLabel: "Minimum withdrawal",
  manageMethod: "Manage Method",
  totalLabel: "Total Withdrawal Amount",
  activeBalanceLabel: "Active Balance",
  feeLabel: "Withdraw fee",
  couponLabel: "Coupon code",
  couponPlaceholder: "Enter coupon code",
  couponApply: "Apply",
  couponRemove: "Remove",
  couponDiscountLabel: "Coupon discount",
  remainingLabel: "Remaining cashback",
  receiveLabel: "You will receive",
  myCashbackToggleLabel: "Withdraw from MyCashback",
  myCashbackSummaryLabel: "MyCashback amount",
  myCashbackEarnHint:
    "Earn available GoGoCash cashback first (min 50 THB available, withdraw at least 25 THB GGC + 25 THB MyCashback).",
  gogocashAmountLabel: "GoGoCash amount",
  withdrawCta: "Withdraw",
  helpAria: "Explain total, pending, and withdrawn cashback",
  helpLines: [
    "Total is your lifetime confirmed cashback.",
    "Pending cashback is still being validated by the store.",
    "Withdrawn is what you have already cashed out.",
  ],
} as const;

function firstSearchParam(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw.trim().toUpperCase() : "";
}

/** #3106: every figure on this screen is cut to 2 decimals, never rounded. */
export function formatThb(value: number): string {
  return cutMoney2(value).toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });
}

/**
 * A bare amount for the withdrawal copy ("{amount} THB"), with 2 decimals, cut
 * and never rounded (#3106).
 */
export function formatWithdrawAmountText(amount: number): string {
  return cutMoney2(amount).toFixed(2);
}

type SelectOption = {
  value: string;
  label: string;
  sublabel?: string;
  /**
   * What the CLOSED bar shows once this option is the chosen one, when that needs to say
   * more than the list row does. The bank select uses it to name the account as well as
   * the bank; every other caller omits it and the bar keeps showing `label`.
   */
  selectedLabel?: string;
};

/**
 * Tap-to-expand select that stands in for the web's MUI dropdowns (react-native has no native
 * <select>). Closed it reads as a bordered bar + chevron (web parity); tapping expands the options
 * inline below so it never clips inside the scroll view. `hasError` paints the brand-danger border
 * while nothing is selected — mirrors the web's red "Select your bank" empty state. Callers can
 * opt into a static confirmed-value row when one option is the only possible choice.
 */
function MoneyActionSelect({
  value,
  options,
  placeholder,
  onSelect,
  accessibilityLabel,
  hasError = false,
  staticWhenSingleOption = false,
  testID,
}: {
  value: string | null;
  options: readonly SelectOption[];
  placeholder: string;
  onSelect: (value: string) => void;
  accessibilityLabel?: string;
  hasError?: boolean;
  staticWhenSingleOption?: boolean;
  testID?: string;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) ?? null;
  const showError = hasError && !selected;
  const onlyOption =
    staticWhenSingleOption && options.length === 1 ? options[0] : null;

  if (onlyOption) {
    return (
      <View style={styles.selectWrap}>
        <View
          accessibilityLabel={`${accessibilityLabel ?? placeholder}: ${onlyOption.label}`}
          accessible
          style={[styles.selectBar, styles.selectBarStatic]}
          testID={testID}
        >
          <Text numberOfLines={1} style={styles.selectValue}>
            {onlyOption.label}
          </Text>
          <SuccessIcon color={colors.primaryDark} size={18} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.selectWrap}>
      <Pressable
        accessibilityLabel={
          selected?.selectedLabel
            ? `${accessibilityLabel ?? placeholder}: ${selected.selectedLabel}`
            : (accessibilityLabel ?? placeholder)
        }
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((isOpen) => !isOpen)}
        style={[
          styles.selectBar,
          /* Founder call 2026-08-13: a chosen value wears a green frame. Ordered before
             the error border so that, if `showError` is ever allowed to fire while
             something IS selected, red still wins — a wrong value must not look
             confirmed. Today the two are mutually exclusive by construction. */
          selected ? styles.selectBarSelected : null,
          showError ? styles.selectBarError : null,
        ]}
        testID={testID}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.selectValue,
            selected ? null : styles.selectPlaceholder,
          ]}
        >
          {selected ? (selected.selectedLabel ?? selected.label) : placeholder}
        </Text>
        <ChevronDownIcon color={colors.muted} size={18} />
      </Pressable>
      {open ? (
        <View style={styles.selectMenu}>
          {options.length === 0 ? (
            <View style={styles.selectOption}>
              <Text style={styles.selectOptionSub}>No options available</Text>
            </View>
          ) : (
            options.map((option) => (
              <Pressable
                accessibilityLabel={option.label}
                accessibilityRole="button"
                key={option.value}
                onPress={() => {
                  // Only a real change ticks: the option already chosen changes nothing.
                  if (option.value !== value) playHaptic("segmentChange");
                  onSelect(option.value);
                  setOpen(false);
                }}
                style={styles.selectOption}
              >
                <Text style={styles.selectOptionLabel}>{option.label}</Text>
                {option.sublabel ? (
                  <Text style={styles.selectOptionSub}>{option.sublabel}</Text>
                ) : null}
              </Pressable>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

export function CustomerMoneyActionScreen({ mode }: { mode: MoneyActionMode }) {
  // Withdraw and payout-method create/edit: Android window protection
  // (obscured touches, overlays) while this route is focused.
  useSecureWindow();
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  // Optional like useDailyCheckin: the app always has a ToastProvider, a bare render may not.
  const toast = useContext(ToastContext);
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
  // #4661: "Confirm it's you" for a manual MiniPay payout to another wallet.
  // Rendered once, in the withdraw form below; inert until the server asks.
  const stepUp = useAddSignInStepUp();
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
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponApplying, setCouponApplying] = useState(false);
  const [couponFocused, setCouponFocused] = useState(false);
  /*
   * #1159: the desktop page's MyCashback switch is opt-in, default OFF, so
   * MyCashback is never invisible. One choice for the whole visit (D1 c, set
   * below): null until the page first offers MyCashback.
   */
  const [myCashbackChoice, setMyCashbackChoice] = useState<boolean | null>(
    null,
  );
  const couponApplyGenerationRef = useRef(0);
  // The code the coupon page handed over, upper-cased.
  const [arrivedCouponCode, setArrivedCouponCode] = useState(
    () => firstSearchParam(couponQuery).trim().toUpperCase() || null,
  );
  useEffect(() => {
    const next = firstSearchParam(couponQuery);
    if (!next) return;
    setCouponInput((current) => (current.trim() ? current : next));
    setArrivedCouponCode(next.trim().toUpperCase());
  }, [couponQuery]);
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
  // #3107: the paid-only cut-over the server announces on POST /withdraw/check.
  const paidOnlyFrom = paidOnlyNoticeFrom(walletResource.data);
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
  // Local design mix: Withdraw design B on a phone (owner approved 2026-10-14).
  // MiniPay and the crypto-only markets keep today's page: the drawing has
  // neither of them.
  const guideWithdraw =
    mode === "withdraw" &&
    !isDesktop &&
    isDesignMixOn("guideWithdraw") &&
    !minipayRuntime &&
    defaultPayoutTab !== "crypto";
  // Design B has no MyCashback switch: whatever is available is added
  // automatically (owner, 2026-10-14). The desktop page keeps today's opt-in.
  // D1 c (founder, 11 Dec 2026): the layout the member first sees with
  // MyCashback on offer sets the choice once, and after that only the desktop
  // switch changes it. Crossing the desktop line (a fold, a turn, a resized
  // window) used to swap one layout's rule for the other's, so MyCashback
  // joined or left the withdrawal without the member touching anything.
  if (
    myCashbackChoice === null &&
    mode === "withdraw" &&
    !blockWithdrawForm &&
    (linkedMyCashbackTHB ?? 0) > 0
  ) {
    setMyCashbackChoice(guideWithdraw);
  }
  const includeMyCashbackNow = myCashbackChoice ?? false;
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

  // The business-day range the guide quotes, from the same wallet check as the fee.
  // The receipt takes this same value, so the sent page keeps what the member was shown.
  const withdrawProcessingDays = withdrawProcessingDaysLabel(
    isCheckWithdrawResponse(walletResource.data) ? walletResource.data.fee : undefined,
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
  // The phone guide's place (its step, the open bank list and its search). The guide
  // gives way to the desktop form at the desktop line, so it is kept here, where a
  // fold or a rotation across the line and back does not reset it.
  const methodGuideView = useMethodGuideView();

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

  // D1 c (founder, 11 Dec 2026): a saved pick stays picked at every width.
  // Design B lists no crypto wallet, so a crypto pick reads there as "Choose a
  // payout method" and Next refuses it until the member picks a listed method.
  // The default fills only an empty pick or one that is no longer saved, so a
  // crypto destination is replaced only by the member's own pick.
  useEffect(() => {
    if (
      selectedMethodId &&
      methods.some((method) => method.id === selectedMethodId)
    ) {
      return;
    }
    const defaultMethodId =
      payableMethods.find((method) => method.isDefault)?.id ?? "";
    setSelectedMethodId(defaultMethodId);
    if (defaultMethodId) {
      clearWithdrawMethodValidation();
    }
  }, [
    clearWithdrawMethodValidation,
    methods,
    payableMethods,
    selectedMethodId,
  ]);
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
  // Once a coupon is applied, its server preview is the complete, immutable quote shown to
  // the customer. Recomputing from only `discount` can disagree with changed fees or balances.
  const feePreview = appliedFeePreview ?? localFeePreview;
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
        // Design B's page (owner "go 2", 2026-10-16): the pop-up says it is saved and the
        // list opens at once, instead of a green line on the form for a second.
        const savedByPopUp = guideForm && !fromNewMember;
        if (!savedByPopUp) {
          setSuccessMsg(
            tc(
              isEditingMethod
                ? "Payout method updated successfully!"
                : "Payout method saved successfully!",
            ),
          );
        }
        setErrors([]);
        // A payout account saved is a committed money-path write: it answers
        // back, as its failure below always did.
        playHaptic("saveLanded");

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
        } else if (savedByPopUp) {
          toast?.show(tc(GUIDE_TOAST_COPY.methodSaved));
          router.push("/method");
        } else {
          setTimeout(() => {
            router.push("/method");
          }, 1000);
        }
      } catch (error) {
        playHaptic("saveFailed");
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
        if (
          !isDuplicateMethod &&
          !isClientAccountValidation &&
          !isIntegrityRefusal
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
        // evaluateWithdraw decides this on the device before any request, and
        // the message below says what to fix. An amount under the minimum is
        // refused with the Warning feel (owner, 2026-10-24); an invalid amount,
        // an insufficient balance or a missing method stays silent. Only a
        // refusal from the server buzzes as a failure.
        if (decision.error === WITHDRAW_BELOW_MINIMUM_MESSAGE) {
          playHaptic("refused");
        }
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
          ? `${formatWithdrawAmountText(decisionMin)} ${manualCurrency}`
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
  // fixtures build, with no id) accepts the withdrawal. The range is the one the
  // check sheet quoted when the member confirmed, not a later wallet refetch.
  const recordGuideReceipt = (amount: number, method: PayoutMethod, id: string | null) =>
    setGuideReceipt({
      amount,
      at: Date.now(),
      fee: displayFee,
      id,
      method,
      myCashback: includeMyCashbackNow ? myCashbackIncludedTHB : 0,
      processingDays: withdrawProcessingDays,
      receive: youWillReceive,
    });

  const handleWithdraw = () => {
    const { decision, miniPayAddress } = checkWithdrawAttempt();
    if (!decision.ok) return;
    if (!isMiniPayWithdraw && !selectedMethod) {
      return;
    }
    // The member just committed real money: the harder knock, on the tap
    // (haptic language, 2026-10-24). `rewardLanded` follows when it is confirmed.
    playHaptic("commit");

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

            // #4661: the first attempt, and at most one more after "Confirm
            // it's you" (sendWithPayoutWalletProof). Stablecoin-only markets
            // use this rail on native Android too, so each attempt is attested
            // like bank transfer: its own challenge (a nonce is single use),
            // bound to this command's Idempotency-Key. No headers on web/iOS.
            // Each attempt re-checks the account first. The proof rides only
            // on the retry, as `reauth_proof`, and is kept nowhere.
            const sendManual = async (reauthProof?: string) => {
              const attestation = await getPlayIntegrityHeaders({
                action: "withdraw.manual",
                idempotencyKey: command.key,
                post: playIntegrityChallengePost(client, requestIdentity),
              });
              integrity = attestation;

              const submitScope = resolveWithdrawCommandUserScope(
                await sessionStore.getSession(),
              );
              if (submitScope !== userScope) {
                throw new Error(
                  "The signed-in account changed before withdrawal submission.",
                );
              }

              return withdrawApi.requestManual(
                {
                  address: miniPayAddress,
                  amount: decision.amount,
                  currency: manualCurrency,
                  ...(reauthProof ? { reauthProof } : {}),
                },
                command.key,
                attestation.headers,
              );
            };
            const { proven, result: confirmation } =
              await sendWithPayoutWalletProof(sendManual, stepUp.requestProof);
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
            playHaptic("rewardLanded");
            setErrors([]);
            await invalidateCustomerWalletQueries(queryClient);
            // No client producer for withdraw_requested / cashback_withdraw_success:
            // those are server-owned money events (the API emits
            // `withdrawal.requested` from createManualWithdrawRequest). Firing them
            // here too would double-count every MiniPay withdrawal. Pinned by
            // analytics-intent-wiring.test.ts.
            const submittedMessage = tc(
              "Cashback withdrawal of {amount} {currency} to MiniPay submitted successfully!",
            )
              .replace("{amount}", formatWithdrawAmountText(decision.amount))
              .replace("{currency}", manualCurrency);
            // #4661: a payout made with a proof goes to another wallet, so it
            // waits out the server's 72-hour cool-down. The member hears it here.
            setSuccessMsg(
              proven
                ? `${submittedMessage} ${tc(PAYOUT_WALLET_COPY.PAYOUT_WALLET_COOLDOWN)}`
                : submittedMessage,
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
          playHaptic("rewardLanded");
          setErrors([]);
          await invalidateCustomerWalletQueries(queryClient);
          // withdraw_requested + cashback_withdraw_success are server-owned
          // (API withdraw.service). Do not dual-emit from the client confirm path.
          setSuccessMsg(
            tc(
              "Cashback withdrawal of {amount} THB to {bank} submitted successfully!",
            )
              .replace("{amount}", formatWithdrawAmountText(decision.amount))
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
          playHaptic("saveFailed");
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
          const uncertainNetworkFailure =
            !catalogCopy &&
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
      playHaptic("rewardLanded");
      setErrors([]);
      setFixturesWithdrawn((current) => current + decision.amount);
      setSuccessMsg(
        tc(
          "Cashback withdrawal of {amount} {currency} to MiniPay submitted successfully!",
        )
          .replace("{amount}", formatWithdrawAmountText(decision.amount))
          .replace("{currency}", manualCurrency),
      );
      return;
    }
    if (!selectedMethod) {
      return;
    }
    playHaptic("rewardLanded");
    setErrors([]);
    setFixturesWithdrawn((current) => current + decision.amount);
    setSuccessMsg(
      tc(
        "Cashback withdrawal of {amount} THB to {bank} submitted successfully!",
      )
        .replace("{amount}", formatWithdrawAmountText(decision.amount))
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
          hasMyCashback={
            includeMyCashbackNow && (linkedMyCashbackTHB ?? 0) > 0
          }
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
          paidOnlyFrom={paidOnlyFrom}
          processingDays={withdrawProcessingDays}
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
          {isDesktop ? (
            <Text style={styles.withdrawScreenTitle}>
              {tc(withdrawCopy.screenTitle)}
            </Text>
          ) : null}
          <CustomerAccountResourceState
            embedded
            loadingSkeleton={<WalletSkeleton />}
            resource={walletResource}
            resourceLabel="wallet"
          />
        </View>
      );

      // One frame at every width, as for the form below. The blocked state needs
      // the back row MORE than the form does: a member who cannot withdraw yet
      // would otherwise be on a page with no way out. Desktop shows the rail instead.
      return (
        <ProfileSubPageFrame
          activeRouteId="wallet"
          onBackPress={goBackToOrigin}
          showProfileRail={isDesktop}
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
        {isDesktop ? (
          <Text style={styles.withdrawScreenTitle}>
            {tc(withdrawCopy.screenTitle)}
          </Text>
        ) : null}

        <View style={styles.withdrawCard}>
          <View style={styles.withdrawHeaderRow}>
            <Text style={styles.withdrawHeading}>
              {tc(withdrawCopy.cardHeading)}
            </Text>
            <Pressable
              accessibilityLabel={tc(withdrawCopy.helpAria)}
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setHelpOpen((isOpen) => !isOpen)}
              style={styles.helpButton}
            >
              <HelpIcon color={colors.muted} size={22} />
            </Pressable>
          </View>

          {helpOpen ? (
            <View style={styles.helpPanel}>
              {withdrawCopy.helpLines.map((line) => (
                <Text key={line} style={styles.helpLine}>
                  • {tc(line)}
                </Text>
              ))}
            </View>
          ) : null}

          <PaidOnlyWithdrawNotice
            from={paidOnlyFrom}
            testID="withdraw-paid-only-notice"
          />

          <View style={styles.innerSection}>
            {/* Amount block — big centered input with the brand-green underline */}
            <View style={styles.amountBlock}>
              <Text style={styles.amountLabel}>
                {tc(withdrawCopy.amountLabel)}
              </Text>
              <View style={styles.amountInputWrap}>
                <TextInput
                  accessibilityLabel={tc(withdrawCopy.amountLabel)}
                  // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
                  dataSet={{ phBlock: "true" }}
                  inputMode="decimal"
                  keyboardType="decimal-pad"
                  onChangeText={setWithdrawAmount}
                  placeholder="0.00"
                  placeholderTextColor={colors.placeholder}
                  style={styles.amountInput}
                  value={withdrawAmount}
                />
              </View>
              <Text style={styles.availableCaption}>
                {tc(withdrawCopy.availableLabel)} :{" "}
                {displayBalance === null
                  ? "—"
                  : `${formatThb(displayBalance)} THB`}
              </Text>
              {withdrawAmountProblem ? (
                <Text
                  style={styles.amountProblem}
                  testID="withdraw-amount-problem"
                >
                  {withdrawAmountProblem.kind === "above_balance"
                    ? tc(withdrawCopy.amountAboveBalanceLabel).replace(
                        "{amount}",
                        formatThb(withdrawAmountProblem.available),
                      )
                    : tc(withdrawCopy.amountBelowMinimumLabel).replace(
                        "{amount}",
                        formatThb(withdrawAmountProblem.minimum),
                      )}
                </Text>
              ) : null}
            </View>

            {showMyCashbackToggle ? (
              <View style={styles.fieldBlock}>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: includeMyCashbackNow }}
                  // RN Web does not turn accessibilityState into aria-checked.
                  aria-checked={includeMyCashbackNow}
                  accessibilityLabel={tc(withdrawCopy.myCashbackToggleLabel)}
                  onPress={() => setMyCashbackChoice((on) => !(on ?? false))}
                  style={[
                    styles.myCashbackToggleRow,
                    stackMyCashbackToggle
                      ? styles.myCashbackToggleRowStacked
                      : null,
                  ]}
                  testID="withdraw-mycashback-toggle"
                >
                  <View style={styles.myCashbackToggleCopy}>
                    <Text style={styles.fieldLabel}>
                      {tc(withdrawCopy.myCashbackToggleLabel)}
                    </Text>
                    <Text style={styles.availableCaption}>
                      {formatThb(linkedMyCashbackTHB ?? 0)} THB{" "}
                      {tc("available")}
                    </Text>
                    {includeMyCashbackNow && myCashbackInclusionBlocker ? (
                      <Text
                        style={[
                          styles.availableCaption,
                          { color: colors.danger },
                        ]}
                        testID="withdraw-mycashback-gate-blocker"
                      >
                        {myCashbackInclusionBlocker}
                      </Text>
                    ) : includeMyCashbackNow ? null : (
                      <Text style={styles.availableCaption}>
                        {tc(withdrawCopy.myCashbackEarnHint)}
                      </Text>
                    )}
                  </View>
                  <View
                    style={[
                      styles.switchOuter,
                      stackMyCashbackToggle
                        ? styles.myCashbackToggleSwitchStacked
                        : null,
                      includeMyCashbackNow && styles.switchOuterOn,
                    ]}
                  >
                    <View
                      style={[
                        styles.switchInner,
                        includeMyCashbackNow && styles.switchInnerOn,
                      ]}
                    />
                  </View>
                </Pressable>
              </View>
            ) : null}

            {/* Withdrawal method + bank selectors */}
            <View style={styles.fieldBlock}>
              <Text style={styles.fieldLabel}>
                {tc(withdrawCopy.methodLabel)}
              </Text>
              {/* One available method is a confirmed value, not a decision. The
                  selector becomes interactive automatically when MiniPay adds a
                  second option. */}
              <MoneyActionSelect
                accessibilityLabel={tc(withdrawCopy.methodLabel)}
                onSelect={(method) => {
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
                options={[
                  {
                    value: "bank_transfer",
                    label: tc(withdrawCopy.bankTransfer),
                  },
                  ...(minipayRuntime
                    ? [
                        {
                          value: "minipay_manual",
                          label: tc("MiniPay (Crypto)"),
                        },
                      ]
                    : []),
                ]}
                placeholder={tc(withdrawCopy.bankTransfer)}
                staticWhenSingleOption
                testID="withdraw-method-select"
                value={withdrawMethod}
              />
              {isMiniPayWithdraw ? (
                <View style={{ gap: 10 }}>
                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    onChangeText={setMiniPayWithdrawAddress}
                    placeholder={tc("0x… MiniPay wallet address")}
                    placeholderTextColor={colors.placeholder}
                    style={styles.amountInput}
                    testID="withdraw-minipay-address"
                    value={miniPayWithdrawAddress}
                  />
                  <View
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
                  >
                    {MANUAL_WITHDRAW_CURRENCIES.map((currency) => (
                      <Pressable
                        key={currency}
                        accessibilityRole="button"
                        onPress={() => setManualCurrency(currency)}
                        style={[
                          styles.manageButton,
                          manualCurrency === currency && {
                            borderColor: colors.primary,
                          },
                        ]}
                        testID={`withdraw-currency-${currency}`}
                      >
                        <Text style={styles.manageButtonText}>{currency}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <Text style={styles.minText}>
                    {tc(withdrawCopy.availableLabel)}:{" "}
                    {formatThb(knownBalanceUsd)} {manualCurrency}
                  </Text>
                </View>
              ) : (
                /* Only show the required-field border after a rejected submit. A saved
                    default method is hydrated above and should never look invalid on load. */
                <MoneyActionSelect
                  accessibilityLabel={tc(withdrawCopy.bankPlaceholder)}
                  hasError={withdrawMethodValidationAttempted}
                  onSelect={(methodId) => {
                    setSelectedMethodId(methodId);
                    clearWithdrawMethodValidation();
                  }}
                  options={methods.map((m) => ({
                    value: m.id,
                    label: m.bankName,
                    /* The list row disambiguates two accounts at one bank, so it keeps the
                       full number. The closed bar is the payout destination a member
                       confirms at a glance — bank alone could not answer "which account?"
                       Masked with the SAME expression the Withdraw Methods page uses, so
                       one account never shows two different tails across the two screens.
                       Display only: #1134: a mask written back fails digits-only
                       validation, and `accountNo` above stays the raw value. */
                    selectedLabel: `${m.bankName} ${
                      m.maskedAccount ?? maskAccountNumber(m.accountNo)
                    }`,
                    sublabel: m.accountNo,
                  }))}
                  placeholder={tc(withdrawCopy.bankPlaceholder)}
                  testID="withdraw-bank-select"
                  value={selectedMethodId || null}
                />
              )}
              <View style={styles.minRow}>
                <Text style={styles.minText}>
                  {tc(withdrawCopy.minWithdrawLabel)}:{" "}
                  {formatThb(effectiveMinWithdraw)} THB
                </Text>
                <Link asChild href="/method">
                  <Pressable
                    accessibilityRole="button"
                    style={styles.manageButton}
                  >
                    <Text style={styles.manageButtonText}>
                      {tc(withdrawCopy.manageMethod)}
                    </Text>
                  </Pressable>
                </Link>
              </View>
            </View>

            <View style={styles.couponCard}>
              <View style={styles.couponHeader}>
                <View style={styles.couponIcon}>
                  <CouponIcon
                    color={colors.primaryDark}
                    size={20}
                    strokeWidth={typography.iconStrokeWidth}
                  />
                </View>
                <View style={styles.couponHeadingCopy}>
                  <View style={styles.couponTitleRow}>
                    <Text style={styles.fieldLabel}>
                      {tc(withdrawCopy.couponLabel)}
                    </Text>
                    <View style={styles.optionalPill}>
                      <Text style={styles.optionalPillText}>
                        {tc("Optional")}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.couponHelper}>
                    {tc(
                      "Apply a valid code to reduce the withdrawal fee. Your balance stays unchanged.",
                    )}
                  </Text>
                </View>
              </View>
              <View
                style={[
                  styles.couponInputRow,
                  stackCouponField ? styles.couponInputRowStacked : null,
                ]}
              >
                <View
                  style={[
                    styles.couponInputShell,
                    stackCouponField
                      ? styles.couponInputShellStacked
                      : styles.couponInputShellInline,
                    couponFocused ? styles.couponInputShellFocused : null,
                    couponError ? styles.couponInputShellError : null,
                    appliedCouponCode ? styles.couponInputShellApplied : null,
                  ]}
                >
                  {appliedCouponCode ? (
                    <SuccessIcon color={colors.primaryDark} size={19} />
                  ) : (
                    <CouponIcon
                      color={couponError ? colors.danger : colors.muted}
                      size={19}
                    />
                  )}
                  <TextInput
                    accessibilityLabel={tc(withdrawCopy.couponLabel)}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    editable={!appliedCouponCode && !couponApplying}
                    onBlur={() => setCouponFocused(false)}
                    onChangeText={(value) => {
                      setCouponInput(value);
                      if (couponError) setCouponError(null);
                    }}
                    onFocus={() => setCouponFocused(true)}
                    placeholder={tc(withdrawCopy.couponPlaceholder)}
                    placeholderTextColor={colors.placeholder}
                    style={styles.couponInput}
                    testID="withdraw-coupon-input"
                    value={couponInput}
                  />
                </View>
                {appliedCouponCode ? (
                  <MotionPressable
                    accessibilityLabel={tc(withdrawCopy.couponRemove)}
                    accessibilityRole="button"
                    onPress={handleRemoveCoupon}
                    pressScale={0.98}
                    style={[
                      styles.couponActionButton,
                      styles.couponRemoveButton,
                      stackCouponField
                        ? styles.couponActionButtonStacked
                        : null,
                    ]}
                  >
                    <Text
                      style={[styles.couponActionText, styles.couponRemoveText]}
                    >
                      {tc(withdrawCopy.couponRemove)}
                    </Text>
                  </MotionPressable>
                ) : (
                  <MotionPressable
                    accessibilityLabel={tc(withdrawCopy.couponApply)}
                    accessibilityRole="button"
                    accessibilityState={{
                      busy: couponApplying,
                      disabled:
                        couponApplying || couponInput.trim().length === 0,
                    }}
                    disabled={couponApplying || couponInput.trim().length === 0}
                    onPress={handleApplyCoupon}
                    pressScale={0.98}
                    style={[
                      styles.couponActionButton,
                      stackCouponField
                        ? styles.couponActionButtonStacked
                        : null,
                      couponApplying || couponInput.trim().length === 0
                        ? styles.couponActionButtonDisabled
                        : null,
                    ]}
                  >
                    <Text style={styles.couponActionText}>
                      {couponApplying
                        ? tc("Applying…")
                        : tc(withdrawCopy.couponApply)}
                    </Text>
                  </MotionPressable>
                )}
              </View>
              {couponError ? (
                <View
                  accessibilityLiveRegion="polite"
                  style={[styles.couponStatus, styles.couponStatusError]}
                >
                  <AlertIcon color={colors.danger} size={16} />
                  <Text style={styles.couponErrorText}>{couponError}</Text>
                </View>
              ) : null}
              {appliedCouponCode ? (
                <View
                  accessibilityLiveRegion="polite"
                  style={[styles.couponStatus, styles.couponStatusApplied]}
                >
                  <SuccessIcon color={colors.primaryDark} size={16} />
                  <Text style={styles.couponAppliedText}>
                    {appliedCouponCode} {tc("applied")} · {tc("You save")}{" "}
                    {formatThb(displayDiscount)} THB
                  </Text>
                </View>
              ) : null}
            </View>

            {/* Total Withdrawal Amount breakdown */}
            <View style={styles.totalsBlock}>
              <Text style={styles.fieldLabel}>
                {tc(withdrawCopy.totalLabel)}
              </Text>
              {/* Founder call 2026-08-13: always listed, opening at 0.00 THB and tracking
                  the field above. It used to appear only once a valid amount existed, so
                  the summary grew a row mid-flow and pushed the total down as you typed.
                  The fallback also absorbs a half-typed "1.2." — parseWithdrawAmount
                  returns NaN there, which would otherwise format straight into the row. */}
              <View style={styles.totalRow}>
                <Text style={styles.totalRowLabel}>
                  {tc(withdrawCopy.gogocashAmountLabel)}
                </Text>
                <Text style={styles.totalRowValue}>
                  {formatThb(
                    Number.isFinite(parsedWithdrawAmount) &&
                      parsedWithdrawAmount > 0
                      ? parsedWithdrawAmount
                      : 0,
                  )}{" "}
                  THB
                </Text>
              </View>
              {myCashbackIncludedTHB > 0 ? (
                <View style={styles.totalRow} testID="withdraw-mycashback-line">
                  <Text style={styles.totalRowLabel}>
                    {tc(withdrawCopy.myCashbackSummaryLabel)}
                  </Text>
                  <Text style={styles.totalRowValue}>
                    {formatThb(myCashbackIncludedTHB)} THB
                  </Text>
                </View>
              ) : null}
              <View style={styles.totalRow}>
                <Text style={styles.totalRowLabel}>
                  {tc(withdrawCopy.feeLabel)}
                </Text>
                {displayDiscount > 0 ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Text
                      style={[
                        styles.totalRowValue,
                        { textDecorationLine: "line-through", opacity: 0.55 },
                      ]}
                    >
                      {formatThb(displayBaseFee)}
                    </Text>
                    <Text style={styles.totalRowValue}>
                      {formatThb(displayFee)} THB
                    </Text>
                  </View>
                ) : (
                  <Text style={styles.totalRowValue}>
                    {formatThb(displayFee)} THB
                  </Text>
                )}
              </View>
              {displayDiscount > 0 ? (
                <View style={styles.totalRow}>
                  <Text style={styles.totalRowLabel}>
                    {tc(withdrawCopy.couponDiscountLabel)}
                  </Text>
                  <Text style={styles.totalRowValue}>
                    −{formatThb(displayDiscount)} THB
                  </Text>
                </View>
              ) : null}
              <View style={styles.totalDivider} />
              <View style={styles.totalRow}>
                <Text style={styles.receiveLabel}>
                  {tc(withdrawCopy.receiveLabel)}
                </Text>
                <Text style={styles.receiveValue}>
                  {/* Founder call 2026-08-13: 0.00 THB, not an em dash. `localFeePreview`
                      is computed on the device from the entered amount — there is no
                      pending server quote this could be standing in for — so with no
                      usable amount, zero is the true answer rather than a placeholder.
                      An unusable amount is reported by `withdrawAmountProblem` separately,
                      so this row only has to say how much. */}
                  {`${formatThb(youWillReceive ?? 0)} THB`}
                </Text>
              </View>
            </View>
          </View>

          {/* Notifications */}
          {errors.length > 0 ? (
            <View style={styles.errorBanner}>
              <AlertIcon color={colors.danger} size={18} />
              <View style={styles.errorContent}>
                {errors.map((e, idx) => (
                  <Text key={idx} style={styles.errorText}>
                    • {e}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}

          {successMsg ? (
            <View style={styles.successBanner}>
              <SuccessIcon color={colors.primaryDark} size={18} />
              <Text style={styles.successText}>{successMsg}</Text>
            </View>
          ) : null}

          {/* Founder call 2026-08-13: Withdraw alone. The "Back to Wallet" button beside
              it is gone — the frame's back row at the top of the page is the exit, and two
              of them a screen apart read as two destinations. */}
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
        </View>
        {/* Owner placement 2026-08-15, and BELOW the withdraw card rather than inside it:
            a member who finds less here than they expected is the one who needs the
            missing-order route, but nothing may sit between the amount and its own
            submit button. */}
        <ShortcutCardGroup cards={["missingOrders"]} />
        {/* #4661: the "Confirm it's you" sheet for a manual payout to another wallet. */}
        {stepUp.sheet}
      </View>
    );

    // One frame at every width (foldable plan, slice 1.4). Desktop used to return
    // AccountPageShell here, so a fold, a rotation or a resized window that crossed
    // the desktop line swapped the element above withdrawBody and React remounted
    // it: the "Confirm it's you" sheet lost a typed password or code and started
    // its proof step again. The frame renders one tree at both widths (#9012); the
    // rail shows on desktop only, so the phone page is unchanged.
    return (
      <ProfileSubPageFrame
        activeRouteId="wallet"
        keyboardAware
        onBackPress={goBackToOrigin}
        showProfileRail={isDesktop}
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
      {mode === "method" ? (
        <View style={styles.sectionWrap}>
          <Text style={styles.infoTitle}>{tc("Payout Methods")}</Text>

          <View style={styles.methodListCard}>
            {methods.map((item) => (
              <View key={item.id} style={styles.methodItemRow}>
                <View style={styles.methodIconBox}>
                  {item.type === "promptpay" ? (
                    <PhoneIcon color={colors.primaryDark} size={20} />
                  ) : item.type === "bank" ? (
                    <BankIcon color={colors.primaryDark} size={20} />
                  ) : (
                    <CryptoIcon color={colors.primaryDark} size={20} />
                  )}
                </View>
                <View style={styles.methodDetails}>
                  <Text style={styles.methodRowTitle}>{item.bankName}</Text>
                  <Text style={styles.methodRowSub}>{item.accountNo}</Text>
                </View>
                {item.isDefault ? (
                  <View style={styles.defaultPill}>
                    <Text style={styles.defaultPillText}>{tc("Default")}</Text>
                  </View>
                ) : null}
              </View>
            ))}
          </View>

          <Link asChild href="/method/create">
            <Pressable style={styles.primaryAction}>
              <PlusIcon color={colors.onPrimary} size={16} />
              <Text style={styles.primaryActionText}>
                {tc("Add Payout Method")}
              </Text>
            </Pressable>
          </Link>
        </View>
      ) : null}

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
          {errors.length > 0 ? (
            <View style={styles.errorBanner}>
              <AlertIcon color={colors.danger} size={18} />
              <View style={styles.errorContent}>
                {errors.map((e, idx) => (
                  <Text key={idx} style={styles.errorText}>
                    • {e}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}

          {successMsg ? (
            <View style={styles.successBanner}>
              <SuccessIcon color={colors.primaryDark} size={18} />
              <Text style={styles.successText}>{successMsg}</Text>
            </View>
          ) : null}

          {/* Tab Form Containers */}
          <View style={styles.formCard}>
            {createTab === "bank" ? (
              <View style={styles.formSection}>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>{tc("Bank Name")}</Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "bankName" ? styles.inputFocused : null,
                    ]}
                  >
                    <TextInput
                      onBlur={() => setFocusedField(null)}
                      onChangeText={setBankName}
                      onFocus={() => setFocusedField("bankName")}
                      placeholder={tc("Select bank (e.g. SCB, Kasikorn)")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={bankName}
                    />
                  </View>
                </View>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>{tc("Account Number")}</Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "bankAccountNo"
                        ? styles.inputFocused
                        : null,
                    ]}
                  >
                    <TextInput
                      // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
                      dataSet={{ phBlock: "true" }}
                      keyboardType="numeric"
                      onBlur={() => setFocusedField(null)}
                      onChangeText={(value) =>
                        setBankAccountNo(
                          normalizeDigitPayoutAccountInput(value),
                        )
                      }
                      onFocus={() => setFocusedField("bankAccountNo")}
                      placeholder={tc("Account Number")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={bankAccountNo}
                    />
                  </View>
                </View>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>
                    {tc("Account Owner Name")}
                  </Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "bankAccountName"
                        ? styles.inputFocused
                        : null,
                    ]}
                  >
                    <TextInput
                      // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
                      dataSet={{ phBlock: "true" }}
                      onBlur={() => setFocusedField(null)}
                      onChangeText={setBankAccountName}
                      onFocus={() => setFocusedField("bankAccountName")}
                      placeholder={tc("Full Name")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={bankAccountName}
                    />
                  </View>
                </View>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>
                    {tc("Owner English Name")}
                  </Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "bankEnglishName"
                        ? styles.inputFocused
                        : null,
                    ]}
                  >
                    <TextInput
                      // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
                      dataSet={{ phBlock: "true" }}
                      onBlur={() => setFocusedField(null)}
                      onChangeText={setBankEnglishName}
                      onFocus={() => setFocusedField("bankEnglishName")}
                      placeholder={tc("English Name")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={bankEnglishName}
                    />
                  </View>
                </View>
                <View style={styles.defaultRow}>
                  <Text style={styles.inputLabel}>
                    {tc("Set as Default Method")}
                  </Text>
                  <Pressable
                    onPress={() => setBankIsDefault(!bankIsDefault)}
                    style={[
                      styles.switchOuter,
                      bankIsDefault && styles.switchOuterOn,
                    ]}
                  >
                    <View
                      style={[
                        styles.switchInner,
                        bankIsDefault && styles.switchInnerOn,
                      ]}
                    />
                  </Pressable>
                </View>
              </View>
            ) : null}

            {createTab === "promptpay" ? (
              <View style={styles.formSection}>
                <View style={styles.idTypeRow}>
                  <Pressable
                    onPress={() => setPpIdType("phone")}
                    style={[
                      styles.idTypeBtn,
                      ppIdType === "phone" && styles.idTypeBtnActive,
                    ]}
                  >
                    <View
                      style={[
                        styles.radioOuter,
                        ppIdType === "phone" && styles.radioOuterActive,
                      ]}
                    >
                      {ppIdType === "phone" ? (
                        <View style={styles.radioInner} />
                      ) : null}
                    </View>
                    <Text
                      style={[
                        styles.idTypeBtnText,
                        ppIdType === "phone" && styles.idTypeBtnTextActive,
                      ]}
                    >
                      {tc("Phone ID")}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setPpIdType("citizen")}
                    style={[
                      styles.idTypeBtn,
                      ppIdType === "citizen" && styles.idTypeBtnActive,
                    ]}
                  >
                    <View
                      style={[
                        styles.radioOuter,
                        ppIdType === "citizen" && styles.radioOuterActive,
                      ]}
                    >
                      {ppIdType === "citizen" ? (
                        <View style={styles.radioInner} />
                      ) : null}
                    </View>
                    <Text
                      style={[
                        styles.idTypeBtnText,
                        ppIdType === "citizen" && styles.idTypeBtnTextActive,
                      ]}
                    >
                      {tc("Citizen ID")}
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>{tc("PromptPay Code")}</Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "ppCode" ? styles.inputFocused : null,
                    ]}
                  >
                    <TextInput
                      keyboardType="numeric"
                      onBlur={() => setFocusedField(null)}
                      onChangeText={(value) =>
                        setPpCode(normalizeDigitPayoutAccountInput(value))
                      }
                      onFocus={() => setFocusedField("ppCode")}
                      placeholder={tc("Phone number or 13-digit ID")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={ppCode}
                    />
                  </View>
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>{tc("Owner Thai Name")}</Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "ppThaiName"
                        ? styles.inputFocused
                        : null,
                    ]}
                  >
                    <TextInput
                      onBlur={() => setFocusedField(null)}
                      onChangeText={setPpThaiName}
                      onFocus={() => setFocusedField("ppThaiName")}
                      placeholder={tc("ภาษาไทย")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={ppThaiName}
                    />
                  </View>
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>
                    {tc("Owner English Name")}
                  </Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "ppEnglishName"
                        ? styles.inputFocused
                        : null,
                    ]}
                  >
                    <TextInput
                      onBlur={() => setFocusedField(null)}
                      onChangeText={setPpEnglishName}
                      onFocus={() => setFocusedField("ppEnglishName")}
                      placeholder={tc("English Name")}
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={ppEnglishName}
                    />
                  </View>
                </View>

                <View style={styles.defaultRow}>
                  <Text style={styles.inputLabel}>
                    {tc("Set as Default Method")}
                  </Text>
                  <Pressable
                    onPress={() => setPpIsDefault(!ppIsDefault)}
                    style={[
                      styles.switchOuter,
                      ppIsDefault && styles.switchOuterOn,
                    ]}
                  >
                    <View
                      style={[
                        styles.switchInner,
                        ppIsDefault && styles.switchInnerOn,
                      ]}
                    />
                  </Pressable>
                </View>
              </View>
            ) : null}

            {createTab === "crypto" ? (
              <View style={styles.formSection}>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>
                    {tc("Crypto Wallet Address")}
                  </Text>
                  <View
                    style={[
                      styles.inputBox,
                      focusedField === "cryptoAddress"
                        ? styles.inputFocused
                        : null,
                    ]}
                  >
                    <TextInput
                      onBlur={() => setFocusedField(null)}
                      onChangeText={setCryptoAddress}
                      onFocus={() => setFocusedField("cryptoAddress")}
                      placeholder="0x..."
                      placeholderTextColor={colors.placeholder}
                      style={styles.textInput}
                      value={cryptoAddress}
                    />
                  </View>
                </View>
                <View style={styles.defaultRow}>
                  <Text style={styles.inputLabel}>
                    {tc("Set as Default Method")}
                  </Text>
                  <Pressable
                    onPress={() => setCryptoIsDefault(!cryptoIsDefault)}
                    style={[
                      styles.switchOuter,
                      cryptoIsDefault && styles.switchOuterOn,
                    ]}
                  >
                    <View
                      style={[
                        styles.switchInner,
                        cryptoIsDefault && styles.switchInnerOn,
                      ]}
                    />
                  </Pressable>
                </View>
              </View>
            ) : null}

            {/* Commit row INSIDE the card, right-aligned — the locked layout's shape
                (see ProfileInfoPanel's editActionsRow). The wide green button that used
                to sit below the card read as the page's only action and pushed the form
                off the fold. */}
            <View style={styles.payoutActionsRow}>
              <Pressable
                accessibilityLabel={tc("Cancel")}
                accessibilityRole="button"
                onPress={goBackToOrigin}
                style={styles.payoutCancelBtn}
              >
                <Text style={styles.payoutCancelBtnText}>{tc("Cancel")}</Text>
              </Pressable>
              <Pressable
                accessibilityLabel={tc("Save")}
                accessibilityRole="button"
                accessibilityState={{ disabled: !hasPayoutChanges }}
                disabled={!hasPayoutChanges}
                onPress={handleSaveMethod}
                style={[
                  styles.payoutSaveBtn,
                  hasPayoutChanges ? null : styles.payoutSaveBtnDisabled,
                ]}
              >
                <Text style={styles.payoutSaveBtnText}>{tc("Save")}</Text>
                <SaveIcon color={colors.white} size={14} />
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}

      {/* 3. Withdraw (mode="withdraw") early-returns above — the locked frame on phone,
          the profile shell on desktop — so it never reaches these blocks. */}

      {/* 4. MY CASHBACK VIEW */}
      {mode === "myCashback" ? (
        <View style={styles.sectionWrap}>
          <View style={styles.hero}>
            <Text style={styles.kicker}>{tc("Rewards")}</Text>
            <Text style={styles.title}>{tc("My Cashback")}</Text>
            <Text style={styles.body}>
              {tc(
                "Track your reward collections, review pending validations, and proceed to withdrawal.",
              )}
            </Text>
            <Link asChild href="/withdraw">
              <Pressable style={styles.primaryAction}>
                <Text style={styles.primaryActionText}>
                  {tc("View Wallet Options")}
                </Text>
              </Pressable>
            </Link>
          </View>

          {/* #810 — DESIGN FIXTURES. These three amounts have no request behind
              them, yet they rendered on every live account one tap from the
              withdraw form. A live build shows nothing here rather than a
              fabricated payout balance.
              FOLLOW-UP, deliberately not done here: there IS now a per-source
              endpoint. POST /withdraw/check-my-cashback is wired for the profile
              card (useLinkedMyCashbackAvailableTHB), which returns the real
              withdrawable linked balance, so these three could be replaced with
              backend figures instead of hidden. Doing it needs the same
              zero/negative handling the profile resolver documents —
              `availableTHB` is total-minus-withdrawn and can go negative — plus
              real copy for the two amounts that have no field in that payload. */}
          {shouldRenderMyCashbackFixtureSummary(env.accountDataSource) ? (
            <View style={styles.card}>
              <View style={styles.row}>
                <Text style={styles.rowText}>
                  {tc("Total Earning tracked")}
                </Text>
                <Text style={styles.rowValue}>3,504.60 THB</Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.rowText}>{tc("Pending validation")}</Text>
                <Text style={styles.rowValue}>633.60 THB</Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.rowText}>
                  {tc("Available payout balance")}
                </Text>
                <Text style={styles.rowValue}>3,180.24 THB</Text>
              </View>
            </View>
          ) : null}
        </View>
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
        viewState={methodGuideView}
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

function createMoneyActionScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    // Desktop "Add/Edit Withdrawal Method" sub-page form column (web parity max-w-[720px]).
    methodCreateDesktopWrap: {
      gap: spacing.md,
      maxWidth: 720,
      width: "100%",
    },
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    phoneFrame: {
      backgroundColor: colors.background,
      flex: 1,
      maxWidth: mobileShellLayout.contentMaxWidth,
      width: "100%",
    },
    page: {
      gap: spacing.homeStackGap,
      paddingBottom: mobileShellLayout.bottomNavClearance,
      paddingHorizontal: mobileShellLayout.contentHorizontalPadding,
    },
    desktopFooter: {
      marginTop: 64,
    },
    hero: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    kicker: {
      color: colors.primaryDark,
      fontSize: typography.caption,
      fontWeight: "700",
      textTransform: "uppercase",
    },
    title: {
      color: colors.ink,
      fontSize: typography.headline,
      fontWeight: "700",
    },
    body: {
      color: colors.muted,
      fontSize: typography.body,
      lineHeight: 22,
    },
    primaryAction: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 8,
      minHeight: 48,
      justifyContent: "center",
    },
    primaryActionDisabled: {
      opacity: 0.5,
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontSize: typography.body,
      fontWeight: "700",
    },
    secondaryAction: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      minHeight: 44,
      justifyContent: "center",
    },
    secondaryActionText: {
      color: colors.accent,
      fontSize: typography.body,
      fontWeight: "700",
    },
    sectionWrap: {
      gap: spacing.md,
    },
    infoTitle: {
      color: colors.accent,
      fontSize: 28,
      fontWeight: "700",
    },
    methodListCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
    },
    methodItemRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      minHeight: 72,
      paddingHorizontal: 16,
    },
    methodIconBox: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.sm,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    methodDetails: {
      flex: 1,
      paddingHorizontal: 16,
    },
    methodRowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    methodRowSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    defaultPill: {
      backgroundColor: colors.primarySoft,
      borderRadius: radii.chip,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    defaultPillText: {
      color: colors.primaryDark,
      fontSize: 13,
      fontWeight: "800",
    },
    /**
     * Commit row mirroring ProfileInfoPanel's `editActionsRow` / `cancelBtn` /
     * `saveBtnActive` (32pt pills, chip radius, right-aligned, 0.45 when disabled).
     * Duplicated rather than imported because those live module-private inside
     * ProfileInfoPanel; they belong in a shared component the moment a third page
     * needs them.
     */
    payoutActionsRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "flex-end",
    },
    payoutCancelBtn: {
      alignItems: "center",
      backgroundColor: "transparent",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 32,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    payoutCancelBtnText: {
      color: pickThemed(colors, colors.muted, "#C9D1CE"),
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    payoutSaveBtn: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 6,
      height: 32,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    payoutSaveBtnDisabled: {
      opacity: 0.45,
    },
    payoutSaveBtnText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    formCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.md,
      boxShadow: shadows.cardCss,
    },
    formSection: {
      gap: spacing.md,
    },
    inputGroup: {
      gap: 6,
    },
    inputLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    inputBox: {
      alignItems: "center",
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 52,
      // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
      overflow: "hidden",
      paddingHorizontal: 16,
    },
    // Brand-green focus ring on the input wrapper (where the resting border lives).
    inputFocused: {
      borderColor: colors.primary,
    },
    textInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      minHeight: 48,
      // Web: suppress the orange OS-accent UA focus outline; focus is conveyed by the green border.
      outlineColor: "transparent",
      outlineWidth: 0,
    },
    defaultRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      marginVertical: 4,
    },
    switchOuter: {
      backgroundColor: colors.border,
      borderRadius: radii.chip,
      height: 24,
      padding: 2,
      width: 44,
    },
    switchOuterOn: {
      backgroundColor: colors.primary,
    },
    switchInner: {
      backgroundColor: colors.card,
      borderRadius: radii.chip,
      height: 20,
      width: 20,
    },
    switchInnerOn: {
      transform: [{ translateX: 20 }],
    },
    idTypeRow: {
      flexDirection: "row",
      gap: 24,
      marginVertical: 4,
    },
    idTypeBtn: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      minHeight: 28,
    },
    idTypeBtnActive: {},
    radioOuter: {
      alignItems: "center",
      borderColor: colors.controlLine,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 20,
      justifyContent: "center",
      width: 20,
    },
    radioOuterActive: {
      borderColor: colors.primaryDark,
    },
    radioInner: {
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
      height: 12,
      width: 12,
    },
    idTypeBtnText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    idTypeBtnTextActive: {
      color: colors.ink,
      fontWeight: "600",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    row: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 52,
      paddingHorizontal: spacing.md,
    },
    rowText: {
      color: colors.ink,
      fontSize: typography.body,
      fontWeight: "600",
    },
    rowValue: {
      color: colors.primaryDark,
      fontSize: typography.body,
      fontWeight: "800",
    },
    errorBanner: {
      backgroundColor: "rgba(205,13,13,0.06)",
      borderColor: "rgba(205,13,13,0.2)",
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      padding: spacing.md,
    },
    errorContent: {
      flex: 1,
      gap: 4,
    },
    errorText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
    },
    successBanner: {
      alignItems: "center",
      backgroundColor: "rgba(0,170,128,0.06)",
      borderColor: "rgba(0,170,128,0.2)",
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      padding: spacing.md,
    },
    successText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    // --- Withdraw (web Withdraw page parity) ---
    withdrawScreenTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
    },
    withdrawCard: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.lg,
      // Founder call 2026-08-13: no inset of its own. The frame's sheet already supplies
      // the 16pt page padding, so the card's own 24pt was a second margin — the form read
      // as a narrow column on a 375pt phone. `gap` stays: that is the rhythm between the
      // card's rows, not one of its four sides.
      padding: 0,
    },
    withdrawHeaderRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 8,
    },
    withdrawHeading: sectionHeaderStyle(colors, {
      flex: 1,
    }),
    helpButton: {
      alignItems: "center",
      justifyContent: "center",
      padding: 2,
    },
    helpPanel: {
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: 6,
      padding: spacing.md,
    },
    helpLine: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    innerSection: {
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.lg,
      paddingHorizontal: spacing.lg,
      paddingVertical: 28,
    },
    amountBlock: {
      alignItems: "center",
      gap: 8,
    },
    amountLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 20,
      textAlign: "center",
    },
    amountInputWrap: {
      alignSelf: "center",
      borderBottomColor: colors.primary,
      borderBottomWidth: 2,
      maxWidth: 400,
      width: "100%",
    },
    amountInput: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.display.size,
      fontWeight: "600",
      /*
       * The THAI leading, unconditionally — the same call spendStyles makes on
       * `introSumBig`, for the same reason. This field set 44px by hand with no
       * line box at all, which is #2630 one scale step larger: Anuphan carries
       * marks above and below the line that a Latin-measured box clips, and the
       * placeholder nought renders as a bare "u". happy-dom lays text out with
       * no font metrics, so no render test can see it.
       *
       * Not read per-locale: these styles memoize per THEME, so a
       * locale-sensitive leading would go stale on a language switch.
       */
      lineHeight: typography.display.lineTh,
      // Web: suppress the orange OS-accent UA focus outline; the green underline conveys focus.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 4,
      textAlign: "center",
      width: "100%",
    },
    availableCaption: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      marginTop: 8,
      textAlign: "center",
    },
    // Sits under the balance caption, in the danger colour: it is the reason
    // the payout line is blank, so it belongs beside the amount that caused it.
    amountProblem: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      marginTop: 6,
      textAlign: "center",
    },
    fieldBlock: {
      gap: 12,
    },
    couponCard: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.md,
    },
    couponHeader: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: spacing.sm,
    },
    couponIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.sm,
      flexShrink: 0,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    couponHeadingCopy: {
      flex: 1,
      gap: 4,
      minWidth: 0,
    },
    couponTitleRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    couponHelper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    optionalPill: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    optionalPillText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    couponInputRow: {
      alignItems: "stretch",
      flexDirection: "row",
      gap: spacing.sm,
    },
    couponInputRowStacked: {
      flexDirection: "column",
    },
    couponInputShell: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1.5,
      flexDirection: "row",
      gap: spacing.sm,
      // Same reference box as the selects above it — they stack in one column.
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    couponInputShellInline: {
      flex: 1,
    },
    couponInputShellStacked: {
      width: "100%",
    },
    couponInputShellFocused: {
      borderColor: colors.primary,
      boxShadow: "0 0 0 3px rgba(0, 204, 153, 0.12)",
    },
    couponInputShellError: {
      borderColor: colors.danger,
    },
    couponInputShellApplied: {
      backgroundColor: pickThemed(colors, "#F3FCF9", colors.primarySoft),
      borderColor: colors.primaryDark,
    },
    couponInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
      letterSpacing: 0.7,
      /* Stays BELOW couponInputShell's 44 so the shell decides the height. At 48 this
         child won and the box rendered 51 despite its own minHeight — same relationship
         the reference keeps between its `textInput` (40) and `inputBox` (44). */
      minHeight: 40,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 0,
    },
    couponActionButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      // Founder call 2026-08-13: matches `manageButton`, the other secondary action on
      // this page. Height only — Apply stays a filled rectangle, not an outlined pill.
      minHeight: 36,
      minWidth: 112,
      paddingHorizontal: spacing.lg,
    },
    couponActionButtonStacked: {
      width: "100%",
    },
    couponActionButtonDisabled: {
      opacity: 0.42,
    },
    couponActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    couponRemoveButton: {
      backgroundColor: colors.card,
      borderColor: colors.primaryDark,
    },
    couponRemoveText: {
      color: colors.primaryDark,
    },
    couponStatus: {
      alignItems: "center",
      borderRadius: radii.sm,
      flexDirection: "row",
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    couponStatusError: {
      backgroundColor: pickThemed(colors, "#FFF4F4", colors.field),
    },
    couponStatusApplied: {
      backgroundColor: pickThemed(colors, "#EAFBF5", colors.primarySoft),
    },
    couponErrorText: {
      color: colors.danger,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
    },
    couponAppliedText: {
      color: colors.primaryDark,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    myCashbackToggleRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
      minWidth: 0,
    },
    myCashbackToggleRowStacked: {
      alignItems: "stretch",
      flexDirection: "column",
    },
    myCashbackToggleCopy: {
      flex: 1,
      minWidth: 0,
    },
    myCashbackToggleSwitchStacked: {
      alignSelf: "flex-end",
      flexShrink: 0,
    },
    fieldLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    selectWrap: {
      gap: 6,
    },
    selectBar: {
      alignItems: "center",
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1.5,
      flexDirection: "row",
      justifyContent: "space-between",
      /* Founder call 2026-08-13: Personal Information's `inputBox` is the reference box
         for the whole app, and this was 56 against its 44. Same drift ProfileInfoPanel
         already corrected on its side — see its "read as different apps" note. */
      minHeight: 44,
      // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
      overflow: "hidden",
      paddingHorizontal: 16,
    },
    selectBarSelected: {
      borderColor: colors.primary,
    },
    selectBarError: {
      borderColor: colors.danger,
    },
    selectBarStatic: {
      backgroundColor: colors.fieldMuted,
    },
    selectValue: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
    },
    selectPlaceholder: {
      color: colors.muted,
    },
    selectMenu: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    selectOption: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      gap: 2,
      justifyContent: "center",
      // Matches the reference's own `dropdownOption`: a dropdown row and the field that
      // opens it sit in one column, so a difference between them reads as a misaligned form.
      minHeight: 44,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    selectOptionLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    selectOptionSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    minRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
    },
    minText: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
    },
    manageButton: {
      alignItems: "center",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 36,
      paddingHorizontal: 16,
    },
    manageButtonText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    totalsBlock: {
      gap: 12,
    },
    totalRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    totalRowLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
    },
    totalRowValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    totalDivider: {
      backgroundColor: colors.border,
      height: 1,
      marginVertical: 4,
    },
    receiveLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
    },
    receiveValue: {
      /*
       * Monochrome, like every other figure. The emphasis this row needs is
       * already carried by the size and weight against `receiveLabel`; paying
       * for it in colour would break the founder lock twice over — colour on a
       * figure, and the brand mint outside Cashback — and #00CC99 on white is
       * 2.08:1, below even AA Large.
       */
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    withdrawActions: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      justifyContent: "center",
    },
    withdrawPrimary: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexGrow: 1,
      justifyContent: "center",
      minHeight: 52,
      minWidth: 160,
      paddingHorizontal: 24,
    },
    withdrawPrimaryText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
  });
}
