"use client";
import { memberPendingTHB } from "@/lib/memberPendingMoney";
import Link from "next/link";
import { fetcher, fetcherPost } from "@/lib/axios/client";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import StackedDateTime from "@/components/common/StackedDateTime";
import UserReferralsTab from "@/components/referral/UserReferralsTab";
import MemberSignInsTab from "@/components/user/MemberSignInsTab";
import {
  MemberOpenClaims,
  MemberResolvedClaims,
} from "@/components/missing-orders/MemberMissingClaims";
import { planCycle, CYCLE_LABEL, CYCLE_BADGE } from "@/lib/subscriptionCycle";
import { tierFromScore, CREDIT_TIER_BADGE } from "@/lib/creditTier";
import { isCreditScoreEnabled, isGoGoPassEnabled } from "@/config/featureFlags";
import type { UserMembership } from "@/types/adminModules";
import type { GridColDef } from "@mui/x-data-grid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { ResDataWithdrawsListByUser, ResMCBDetail } from "@/types/withdraw";
import Divider from "@mui/material/Divider";
import { formatPhoneDisplay, pathImage } from "@/utils/helper";
import ModalWithdraw from "./ModalWithdraw";
import { Modal } from "@/components/ui/modal";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import DatePicker from "@/components/form/date-picker";
import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";
import { normalizeUserEmails, normalizeUserMobiles } from "@/lib/userContact";
import {
  conversionAdvSummary,
  conversionGgcEarning,
  conversionUserEarning,
} from "@/lib/conversionFormat";
import {
  getMembershipUsers,
  getTrackingLinks,
  resolveCashbackRequest,
} from "@/lib/api/adminModulesApi";
import { pendingExtraCashbackRequests } from "@/lib/cashbackRequests";
import { isSettledWithdrawStatus } from "@/lib/withdrawStatusFilter";
import { formatCutAmount } from "@/lib/currencyFormat";
import { formatWithdrawTransferCopyAmount } from "./withdrawAmountBreakdown";
import { sumMoneyLines } from "@gogocash/contracts";
import {
  withdrawStatusLabel,
  withdrawStatusTextClass,
  withdrawWalletLabel,
} from "@/lib/withdrawRowDisplay";
import {
  ggcWithdrawableDisplay,
  mcbWalletDisplay,
  totalEarnedCashback,
} from "@/lib/cashbackTotals";
import NoData from "@/components/common/NoData";
import CashbackApprovalNotice from "@/components/wallet/CashbackApprovalNotice";
import UserWalletPanel from "@/components/wallet/UserWalletPanel";
import { usePermissions } from "@/hooks/usePermissions";
import type { Permission } from "@/lib/rbac";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { shouldShowMockOtpHint } from "@/lib/mockOtpHint";
import {
  deleteWithdrawUserData,
  type DeleteWithdrawUserDataResult,
  updateWithdrawUserProfile,
} from "@/lib/api/withdrawUserContactApi";
import WithdrawUserContactEditor from "@/components/withdraw/WithdrawUserContactEditor";
import AdminMyCashbackLinkCard from "@/components/withdraw/AdminMyCashbackLinkCard";
import {
  buildWithdrawUserContactSavePlan,
  createContactRow,
  ensureUserContactRows,
  emptyWithdrawUserEditDraft,
  genderSelectOptions,
  genderSelectStart,
  profileFieldForSave,
  usernameForSave,
  type WithdrawUserEditDraft,
} from "@/lib/withdrawUserContactState";
import type { WithdrawRequestForm } from "./types";
import { DataWithdrawsList } from "@/types/api";
import CopyButton from "@/components/ui/CopyButton";
import PayoutAccountNameCopy from "@/components/withdraw/PayoutAccountNameCopy";
import { payoutAccountNameRows } from "@/components/withdraw/payoutAccountName";
import { ControlButton } from "@/components/ui/control/Control";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import MyCashbackProfileSection from "@/components/withdraw/MyCashbackProfileSection";
import { CheckPill, VerifiedPill } from "@/components/withdraw/VerifiedPill";
import type { MyCashbackResponse } from "@/types/user";
import toast from "react-hot-toast";
import {
  canonicalConversionStatus,
  conversionStatusOverride,
  isApprovedConversionStatus,
} from "@/lib/conversionStatus";
import {
  classifyConversionType,
  CONVERSION_TYPE_META,
} from "@/lib/conversionType";

// recharts arrives through UserScoringPanel and only the flagged subscription
// tab renders this; keep it out of the page chunk.
const UserActiveBenefits = dynamic(
  () => import("@/components/withdraw/UserActiveBenefits"),
  { ssr: false },
);

const WithdrawDetailDataGrid = dynamic(
  () => import("./WithdrawDetailLazyGrids"),
  {
    ssr: false,
    loading: () => (
      <div className="h-64 w-full animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]" />
    ),
  },
);

type DetailTab =
  | "user"
  | "subscription"
  | "conversion"
  | "withdraw"
  | "login"
  | "referrals"
  | "deleteData";

const DELETE_USER_DATA_CONFIRM_PHRASE = "DELETE";

/**
 * #4422: what the Delete user data tab says once a deletion has started, read
 * from the member summary's own fields (#4066). The API never sends
 * `fullName`, so the old "User data deleted" check never matched and the form
 * stayed active. Null while no deletion has started.
 */
function userDataDeletionNotice(
  user: ResDataWithdrawsListByUser["user"] | undefined,
): string | null {
  if (user?.anonymizedAt) {
    return `This member's personal data was removed on ${formatDate(user.anonymizedAt)}. Money records are kept.`;
  }
  if (user?.deletionScheduledFor) {
    return `Deletion scheduled: this member's personal data is removed after ${formatDate(user.deletionScheduledFor)}. Money records are kept.`;
  }
  return null;
}

/**
 * #4422: the toast after Delete user data, from the answer's `status`
 * (AdminMemberErasureService). Only `scheduled` started a deletion here. The
 * other answers wrote nothing, so they give the real date instead of
 * promising 30 days.
 */
function userDataDeletionToast(
  result: DeleteWithdrawUserDataResult | undefined,
): { started: boolean; message: string } {
  const scheduledFor = result?.deletionScheduledFor;
  const anonymizedAt = result?.anonymizedAt;
  switch (result?.status) {
    case "scheduled":
      return {
        started: true,
        message:
          "Deletion scheduled: this member's personal data is removed in 30 days. Money records are kept.",
      };
    case "already_scheduled":
      return {
        started: false,
        message: scheduledFor
          ? `Deletion already scheduled: this member's personal data is removed after ${formatDate(scheduledFor)}. Money records are kept.`
          : "Deletion already scheduled for this member. Money records are kept.",
      };
    case "already_deleted":
      return {
        started: false,
        message: anonymizedAt
          ? `Already deleted: this member's personal data was removed on ${formatDate(anonymizedAt)}. Money records are kept.`
          : "Already deleted: this member's personal data was removed. Money records are kept.",
      };
    default:
      return { started: false, message: "Deletion requested." };
  }
}

const TABS: { id: DetailTab; label: string }[] = [
  { id: "user", label: "User Info" },
  { id: "subscription", label: "Benefits & Scoring" },
  { id: "conversion", label: "Conversions" },
  { id: "withdraw", label: "Finance" },
  { id: "login", label: "Login Tracking" },
  { id: "referrals", label: "Referrals" },
  { id: "deleteData", label: "Delete user data" },
];

/** Frame color + status icon for the withdraw summary stat cards (keyed by
 * status name). Unknown statuses fall back to a neutral gray card. */
type StatusCardStyle = {
  card: string;
  head: string;
  value: string;
  icon: string;
};
const WITHDRAW_STATUS_STYLE: Record<string, StatusCardStyle> = {
  approved: {
    card: "border-emerald-200 bg-emerald-50 dark:border-emerald-500/25 dark:bg-emerald-500/10",
    head: "text-emerald-700 dark:text-emerald-400",
    value: "text-emerald-800 dark:text-emerald-300",
    icon: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.857-9.809a.75.75 0 0 0-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 1 0-1.06 1.061l2.5 2.5a.75.75 0 0 0 1.137-.089l4-5.5Z",
  },
  pending: {
    card: "border-amber-200 bg-amber-50 dark:border-amber-500/25 dark:bg-amber-500/10",
    head: "text-amber-700 dark:text-amber-400",
    value: "text-amber-800 dark:text-amber-300",
    icon: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-13a.75.75 0 0 0-1.5 0v5c0 .414.336.75.75.75h4a.75.75 0 0 0 0-1.5h-3.25V5Z",
  },
  rejected: {
    card: "border-red-200 bg-red-50 dark:border-red-500/25 dark:bg-red-500/10",
    head: "text-red-700 dark:text-red-400",
    value: "text-red-800 dark:text-red-300",
    icon: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM8.28 7.22a.75.75 0 0 0-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 1 0 1.06 1.06L10 11.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L11.06 10l1.72-1.72a.75.75 0 0 0-1.06-1.06L10 8.94 8.28 7.22Z",
  },
  // #3113: returned by the bank, money back in the member's balance. Same
  // tone as the withdraw list badge.
  returned: {
    card: "border-brand-200 bg-brand-50 dark:border-brand-500/25 dark:bg-brand-500/10",
    head: "text-brand-700 dark:text-brand-400",
    value: "text-brand-900 dark:text-brand-300",
    icon: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 6Zm0 8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z",
  },
};
const WITHDRAW_STATUS_STYLE_FALLBACK: StatusCardStyle = {
  card: "border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-white/[0.02]",
  head: "text-gray-600 dark:text-gray-400",
  value: "text-gray-800 dark:text-gray-200",
  icon: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 6Zm0 8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z",
};

/** Saveable shape of the User Info edit form — what `saveUserEdit` persists.
 * Used to drive "disable Save until something changed": transient contact-row
 * UI state (OTP input/verification flags) is excluded so the dirty check only
 * reflects fields that actually get sent. */
type UserEditSnapshot = {
  emails: string[];
  mobiles: string[];
  fullName: string;
  gender: string;
  birthdate: string;
};

const buildUserEditSnapshot = (
  draft: WithdrawUserEditDraft,
): UserEditSnapshot => ({
  emails: ensureUserContactRows(draft.emailRows)
    .map((r) => r.value.trim())
    .filter(Boolean),
  mobiles: ensureUserContactRows(draft.mobileRows)
    .map((r) => r.value.trim())
    .filter(Boolean),
  fullName: draft.fullName,
  gender: draft.gender,
  birthdate: draft.birthdate,
});

/** One-time migration for drafts persisted before contact rows gained clientId. */
const ensureLegacyContactRowShape = (
  draft: WithdrawUserEditDraft,
): WithdrawUserEditDraft => {
  const emailsOk =
    Array.isArray(draft.emailRows) &&
    draft.emailRows.length > 0 &&
    typeof draft.emailRows[0] === "object" &&
    draft.emailRows[0] !== null &&
    "clientId" in draft.emailRows[0];
  const mobilesOk =
    Array.isArray(draft.mobileRows) &&
    draft.mobileRows.length > 0 &&
    typeof draft.mobileRows[0] === "object" &&
    draft.mobileRows[0] !== null &&
    "clientId" in draft.mobileRows[0];
  if (emailsOk && mobilesOk) return draft;
  return {
    ...draft,
    emailRows: emailsOk ? draft.emailRows : [createContactRow("")],
    mobileRows: mobilesOk ? draft.mobileRows : [createContactRow("")],
  };
};

/**
 * #4359: who may answer an "Extra cashback" request. Mirrors the API route
 * (POST /admin/wallets/cashback-request/:id): `@Roles('superadmin')`, with the
 * Accountant admitted by `@MoneyApproval('handler')` (#3113). Everyone else is
 * refused there, so the panel is not offered. A custom role holding
 * `withdraw:approve` is offered it too, as `canDecideWithdrawals` in
 * redesign/withdraw/withdrawActions.ts does: the API admits that role only
 * while WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1, and the browser cannot see it.
 */
function canResolveCashbackRequests(
  apiRole: unknown,
  can: (p: Permission) => boolean,
): boolean {
  return meetsApiRoleFloor(apiRole, "superadmin") || can("withdraw:approve");
}

const WithdrawDetail = () => {
  const queryClient = useQueryClient();
  const { apiRole, can } = usePermissions();
  const { id } = useParams();
  const searchParams = useSearchParams();
  const editUserFromQuery = searchParams.get("editUser") === "1";
  const openedEditFromQueryRef = useRef(false);
  // Allow deep-linking to a tab via ?tab= (e.g. from the membership /
  // subscription admin "View" buttons → Benefits & Scoring).
  const tabParam = searchParams.get("tab");
  // Pre-launch gating: the "Benefits & Scoring" tab hosts BOTH the credit-score
  // and GoGoPass surfaces, so it stays visible while EITHER flag is on and is
  // dropped only when BOTH are hidden. Deriving visibleTabs here (not just at
  // the tab bar) also feeds the activeTab initializer below, so a
  // ?tab=subscription deep-link can never strand activeTab on a removed tab.
  const subscriptionTabEnabled = isCreditScoreEnabled() || isGoGoPassEnabled();
  const visibleTabs = subscriptionTabEnabled
    ? TABS
    : TABS.filter((t) => t.id !== "subscription");
  const [activeTab, setActiveTab] = useState<DetailTab>(
    visibleTabs.some((t) => t.id === tabParam)
      ? (tabParam as DetailTab)
      : "user",
  );
  const [openModal, setOpenModal] = useState<DataWithdrawsList | boolean>(
    false,
  );

  const [form, setForm] = useState<WithdrawRequestForm>({
    file: null,
    id: "",
    status: "",
  });

  const [editingUser, setEditingUser] = useState(false);
  const [showWalletEdit, setShowWalletEdit] = useState(false);
  const [showMcbDetail, setShowMcbDetail] = useState(false);
  const mcbDetailTitleId = useId();
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [savingUser, setSavingUser] = useState(false);
  const [userSaveError, setUserSaveError] = useState<string | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteUserDataLoading, setDeleteUserDataLoading] = useState(false);
  const [deleteUserDataError, setDeleteUserDataError] = useState<string | null>(
    null,
  );
  const [userDraft, setUserDraft] = useState<WithdrawUserEditDraft>(() =>
    ensureLegacyContactRowShape(emptyWithdrawUserEditDraft()),
  );

  const showMockOtpHint = useMemo(() => shouldShowMockOtpHint(), []);

  const [editInitialEmails, setEditInitialEmails] = useState<Set<string>>(
    () => new Set(),
  );
  const [editInitialMobiles, setEditInitialMobiles] = useState<Set<string>>(
    () => new Set(),
  );
  const [userEditSnapshot, setUserEditSnapshot] =
    useState<UserEditSnapshot | null>(null);

  const { data: withdrawDetail, refetch: fetchWithdrawDetail } =
    useQuery<ResDataWithdrawsListByUser>({
      queryKey: ["getWithdrawDetail", id],
      queryFn: () => fetcherPost(`/withdraw/list-check-admin/${id}`),
      // Payout-decision figures: never serve the global no-refetch cache.
      refetchOnMount: "always",
    });

  // isPending/isError are read for the same reason the GoGoCash query below
  // reads them: this tile is a figure an operator checks before releasing a
  // payout, and it used to collapse both states to "0 THB" — asserting an
  // empty MyCashback wallet where the truth was that we had no answer.
  const {
    data: MCBDetail,
    refetch: fetchMCBDetail,
    isPending: MCBDetailPending,
    isError: MCBDetailError,
    isFetching: MCBDetailFetching,
    errorUpdateCount: MCBDetailErrorCount,
  } = useQuery<ResMCBDetail>({
    queryKey: ["MCBDetail", id],
    queryFn: () => fetcherPost(`/withdraw/check-my-cashback-admin/${id}`),
    refetchOnMount: "always",
  });

  // The GoGoCash *withdrawable* figure, which the list-check payload does not
  // carry. Only `checkWithdraw` nets out reserved amounts and applies wallet
  // adjustments; subtracting withdrawals from the approved bucket client-side
  // produces a third, wrong number. Same guards and param shape as the two queries
  // above (AuthAdminGuard + RolesGuard, @Roles('viewer')).
  //
  // No retry: the dominant failure is a deliberate 503
  // (MANUAL_CASHBACK_POLICY_UNRESOLVED) that will not clear on its own, so retrying
  // only delays the honest "Unavailable" the tile is meant to show.
  const {
    data: ggcWithdrawable,
    isPending: ggcWithdrawablePending,
    isError: ggcWithdrawableError,
  } = useQuery<{ netAmountTHB?: number | null }>({
    queryKey: ["ggcWithdrawable", id],
    queryFn: () => fetcherPost(`/withdraw/check-admin/${id}`),
    retry: false,
    refetchOnMount: "always",
  });

  // Total held, paid out, on hold, and left — resolved once so the tile below
  // is markup only. The arithmetic and the never-render-a-fake-zero rule live
  // in `mcbWalletDisplay`, where they are unit-tested.
  const mcbWallet = mcbWalletDisplay({
    detail: MCBDetail,
    isPending: MCBDetailPending,
    isError: MCBDetailError,
  });

  // Which body the MyCashback Wallet modal shows. A failed read is checked
  // before the unlinked flags, the same order as `mcbWalletDisplay`, so a
  // refetch that fails while stale data is kept cannot make the modal say "not
  // linked" under a tile reading "Unavailable". A retry after a failed first
  // read drops the query back to "pending" (there is no data to keep): that is
  // still the unreadable body with its Retry control, not the first-load one.
  const mcbRetrying = MCBDetailPending && MCBDetailErrorCount > 0;
  const mcbModalBody =
    MCBDetailError || mcbRetrying
      ? "unreadable"
      : MCBDetail?.myCashbackAccountUnlinked
        ? "accountUnlinked"
        : MCBDetail?.myCashbackUserUnlinked
          ? "userUnlinked"
          : MCBDetailPending
            ? "loading"
            : mcbWallet.hasAmount
              ? "figures"
              : "unreadable";

  // Set by Retry. When the answer replaces the Retry control, focus moves to
  // the modal heading instead of falling to <body> with the control.
  const mcbHeadingRef = useRef<HTMLHeadingElement>(null);
  const mcbFocusHeadingOnAnswer = useRef(false);
  useEffect(() => {
    if (mcbFocusHeadingOnAnswer.current && mcbModalBody !== "unreadable") {
      mcbFocusHeadingOnAnswer.current = false;
      mcbHeadingRef.current?.focus();
    }
  }, [mcbModalBody]);

  const routeUserId = typeof id === "string" ? id : "";

  // Pending "Extra cashback" requests awaiting super-admin Approve/Reject.
  const cashbackRequests = pendingExtraCashbackRequests(
    withdrawDetail?.allConversions ?? [],
  );
  const canResolveCashback = canResolveCashbackRequests(apiRole, can);

  const resolveRequest = async (
    conversionId: number,
    action: "approve" | "reject",
    reason?: string,
  ) => {
    if (resolvingId !== null) return;
    setResolvingId(conversionId);
    try {
      await resolveCashbackRequest(conversionId, action, reason);
      toast.success(
        action === "approve"
          ? "Cashback approved and credited to the wallet"
          : "Cashback request rejected",
      );
      await fetchWithdrawDetail();
      void queryClient.invalidateQueries({ queryKey: ["admin", "wallet"] });
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          "Could not update the request. Please try again.",
        ),
      );
    } finally {
      setResolvingId(null);
    }
  };

  const {
    data: myCashbackRows,
    isLoading: myCashbackLoading,
    isError: myCashbackError,
  } = useQuery({
    queryKey: ["mycashbackUserProfile", routeUserId],
    queryFn: () =>
      fetcher(`/admin/get-mycashback-user/${encodeURIComponent(routeUserId)}`),
    enabled: Boolean(routeUserId),
  });

  const myCashbackUser = useMemo(() => {
    // API/mock contract is an array; tolerate a single object from older builds.
    if (!myCashbackRows) return null;
    if (Array.isArray(myCashbackRows)) {
      return (myCashbackRows[0] as MyCashbackResponse | undefined) ?? null;
    }
    return myCashbackRows as MyCashbackResponse;
  }, [myCashbackRows]);

  /**
   * MyCashback-only accounts (opened from the MyCashback users tab) have NO row in
   * the GoGoCash `users` collection, so `withdrawDetail.user` comes back empty and
   * the General information summary rendered "—" for everything, as if the Atlas
   * read had failed.
   *
   * Buyer ID, Publisher ID and both timestamps DO exist on the MyCashback document
   * (same field names), so fall back to it. Credit score / tier / membership /
   * subscription are GoGoCash-only concepts — credit score is COMPUTED from the
   * users collection plus conversions and config, and the MyCashback schema has no
   * score, tier, membership or subscription field — so they are labelled
   * not-applicable rather than shown as missing data.
   */
  const isMyCashbackContext = searchParams.get("from") === "mycashback";

  /**
   * Whether `withdrawDetail.user` actually DESCRIBES a MyCashback document
   * rather than a GoGoCash row. ONLY the API flag decides it.
   *
   * This gates the account-metadata fallback below. Borrowing MyCashback
   * timestamps is correct for an unclaimed MyCashback account, which has no
   * GoGoCash row to read — but on a real GoGoCash user it printed the LINKED
   * MyCashback account's creation date under an "Account created" label, which
   * reads as fact and is not.
   *
   * `isMyCashbackContext` used to be ORed in "as a fallback for older API
   * builds that omit the flag", and that OR reopened the bug: MyCashbackUsersTable
   * navigates with `?from=mycashback` on every row, so for anyone arriving from
   * that list the gate stood open no matter what the API said. A GoGoCash row
   * whose own `createdAt` is absent (legacy, pre-timestamps) then borrowed the
   * linked account's date. `??` in the render hid it for rows that do carry
   * timestamps, which is why #1981's regression (`tab=info` only) passed.
   *
   * Admin and API deploy from one monorepo commit, so the "older API" this
   * guarded against is not a state this page ships in. `from=mycashback` still
   * drives the not-applicable standing labels, where the navigation source is
   * the right signal.
   */
  const isMyCashbackAccount = withdrawDetail?.myCashbackOnly === true;

  const myCashbackSummaryFallback = useMemo(() => {
    // Mongo `.lean()` timestamps arrive as Date on this payload; fmtIso takes a
    // string, so normalise rather than widening the formatter.
    const asIso = (value: string | Date | undefined): string | undefined => {
      if (!value) return undefined;
      return value instanceof Date ? value.toISOString() : value;
    };
    const publisherId = myCashbackUser?.publisherId;
    return {
      buyerId: myCashbackUser?.buyerId?.trim() || null,
      createdAt: asIso(myCashbackUser?.createdAt),
      publisherId: typeof publisherId === "string" ? publisherId.trim() : null,
      updatedAt: asIso(myCashbackUser?.updatedAt),
    };
  }, [myCashbackUser]);

  const column = useMemo<GridColDef[]>(
    () => [
      { field: "rowIndex", headerName: "#", width: 44, sortable: false },
      { field: "conversion_id", headerName: "Conversion ID", width: 120 },
      {
        field: "offer_name",
        headerName: "Offer name",
        width: 240,
        renderCell: (params) => {
          const description = conversionAdvSummary(params.row);
          return (
            <div className="flex h-full w-full min-w-0 flex-col justify-center leading-tight">
              <span className="block truncate font-semibold text-gray-800 dark:text-gray-200">
                {params.value ?? "—"}
              </span>
              {description ? (
                <span
                  className="block truncate text-xs text-gray-500 dark:text-gray-400"
                  title={description}
                >
                  {description}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        // What kind of money this row is: a brand purchase, or money GoGoCash
        // minted (quest prize, referral bonus, manual credit). Classified with
        // the backend's synthetic-payout rules so the grid can never disagree
        // with the money pipeline.
        field: "conversion_type",
        headerName: "Type",
        width: 120,
        valueGetter: (_value, row) => classifyConversionType(row),
        renderCell: (params) => {
          const meta = CONVERSION_TYPE_META[classifyConversionType(params.row)];
          return (
            <span
              title={meta.title}
              className={`text-head-sm-desc inline-flex shrink-0 items-center rounded-full px-2 py-0.5 font-medium ${meta.pill}`}
            >
              {meta.label}
            </span>
          );
        },
      },
      {
        field: "conversion_status",
        headerName: "Status",
        width: 100,
        renderCell: (params) => {
          // #3107 follow-up 6: the API marks an approved order that still
          // waits for the partner's payment. It is not withdrawable yet, so
          // it reads in the pending colour with its label. The label is one
          // truncating line with its line height reset, as the Offer name cell
          // does: the column is 100px wide and this grid lets text wrap, so a
          // wrapped label would draw over the rows below. The full text stays
          // in the tooltip and the accessible name.
          // #3107 D3-B: "Taken back" (red) for an order with an open take-back
          // and for a take-back line, "Restored" (green) for a restore line.
          const override = conversionStatusOverride(params.row);
          const tone =
            override?.tone ??
            (isApprovedConversionStatus(params.value)
              ? "positive"
              : canonicalConversionStatus(params.value) === "pending"
                ? "pending"
                : "negative");
          return (
            <div
              className={`flex h-full w-full min-w-0 flex-col justify-center leading-tight ${tone === "positive" ? "text-green-600" : tone === "pending" ? "text-yellow-600" : "text-red-600"} `}
              title={override?.label}
              aria-label={override?.label}
            >
              <span className="block truncate">
                {override?.label ?? params.value}
              </span>
            </div>
          );
        },
      },
      {
        field: "sale_amount",
        headerName: "Sale Amount",
        width: 130,
        renderCell: (params) => {
          return (
            <span>
              {params.value} {params?.row?.currency}
            </span>
          );
        },
      },
      {
        field: "payout",
        headerName: "Total Payout",
        width: 130,
        renderCell: (params) => {
          return (
            <span>
              {params.value} {params?.row?.currency}
            </span>
          );
        },
      },
      {
        // GoGoCash's fee earning on the conversion: a flat 30% of gross payout.
        field: "payout_ggc",
        headerName: "GGC Earning",
        width: 130,
        sortable: false,
        valueGetter: (_value, row) => conversionGgcEarning(row),
        renderCell: (params) => {
          const ggc = Number(params.value ?? 0);
          return (
            <span>
              {formatCutAmount(ggc)} {params?.row?.currency}
            </span>
          );
        },
      },
      {
        // User's net cashback after the system fee is deducted from the gross
        // payout — same formula used by `totalsByStatusAndCurrency` on the
        // backend (withdraw.service.ts:657-662): payout − (payout × fee/100).
        // Manually-added "Extra cashback" carries no fee, so it equals payout.
        field: "payout_user",
        headerName: "User Earning",
        width: 130,
        sortable: false,
        valueGetter: (_value, row) => conversionUserEarning(row),
        renderCell: (params) => {
          const net = Number(params.value ?? 0);
          return (
            <span>
              {formatCutAmount(net)} {params?.row?.currency}
            </span>
          );
        },
      },
      {
        field: "datetime_conversion",
        headerName: "Date",
        width: 100,
        renderCell: (params) => <StackedDateTime value={params.value} />,
      },
      {
        field: "affiliate_remarks",
        headerName: "Note",
        width: 180,
      },
    ],
    [],
  );

  const columnWithdraw = useMemo<GridColDef[]>(
    () => [
      { field: "rowIndex", headerName: "#", width: 44, sortable: false },

      {
        field: "mycashback_id",
        headerName: "Wallet",
        width: 60,
        renderCell: (params) => (
          <span>{withdrawWalletLabel(params?.row?.mycashback_id)}</span>
        ),
      },
      {
        field: "amount_total",
        headerName: "Requested Amount",
        width: 130,
        renderCell: (params) => {
          // #3106 owner call 3: a bare amount, cut, never grouped. THB stays at
          // satang; a token row keeps six decimals. A non-number keeps the
          // formatCutAmount fallback it had before.
          return (
            <span>
              {typeof params.value === "number"
                ? formatWithdrawTransferCopyAmount(
                    params.value,
                    params?.row?.currency,
                  )
                : formatCutAmount(params.value)}{" "}
              {params?.row?.currency}
            </span>
          );
        },
      },
      {
        field: "amount_net",
        headerName: "Net Amount",
        width: 130,
        renderCell: (params) => {
          return (
            <span>
              {typeof params.value === "number"
                ? formatWithdrawTransferCopyAmount(
                    params.value,
                    params?.row?.currency,
                  )
                : formatCutAmount(params.value)}{" "}
              {params?.row?.currency}
            </span>
          );
        },
      },
      {
        field: "status",
        headerName: "Status",
        width: 100,
        renderCell: (params) => {
          return (
            <span className={withdrawStatusTextClass(params.value)}>
              {withdrawStatusLabel(params.value, params.row?.rejection_code)}
            </span>
          );
        },
      },
      {
        field: "method",
        headerName: "Method",
        width: 130,
        renderCell: (params) => {
          return <span>{params.value}</span>;
        },
      },
      {
        field: "method_details",
        headerName: "Details",
        width: 240,
        sortable: false,
        renderCell: (params) => {
          const row = params.row;
          const pairs =
            row?.method === "crypto"
              ? ([
                  ["Address", row?.address],
                  ["Tx Hash", row?.tx_hash],
                ] as const)
              : ([
                  ["Bank name", row?.bank_name],
                  ["Ac. number", row?.account_number],
                  ...payoutAccountNameRows(row?.account_name).map((name) => [
                    name.label,
                    name.value,
                  ]),
                ] as const);
          return (
            <div className="flex h-full w-full min-w-0 flex-col justify-center">
              {pairs.map(([label, value]) => (
                <div
                  key={label}
                  className="flex min-w-0 items-center gap-1 text-sm"
                >
                  <span className="shrink-0 text-gray-500 dark:text-gray-400">
                    {label}:
                  </span>
                  <span className="truncate font-medium text-gray-800 dark:text-gray-100">
                    {value || "—"}
                  </span>
                  {value ? <CopyButton value={String(value).trim()} /> : null}
                </div>
              ))}
            </div>
          );
        },
      },
      {
        field: "slip_file",
        headerName: "Slip File",
        width: 100,
        renderCell: (params) =>
          params.value ? (
            <a
              href={pathImage(params.value)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Attached
            </a>
          ) : (
            <span>N/A</span>
          ),
      },
      {
        field: "createdAt",
        headerName: "Date",
        width: 100,
        renderCell: (params) => <StackedDateTime value={params.value} />,
      },
      {
        field: "_id",
        headerName: "Action",
        width: 180,
        renderCell: (params) => (
          <button
            onClick={() => {
              setOpenModal(params.row);
              setForm({
                id: params.row._id,
                file: null,
                status: params.row.status,
                payout_correction_fields:
                  params.row.payout_correction_fields ?? [],
                payout_correction_note: params.row.payout_correction_note ?? "",
              });
            }}
            className="text-blue-600 hover:text-blue-900 dark:text-blue-400 dark:hover:text-blue-300"
          >
            {params.row.status === "pending" ||
            params.row.status === "awaiting_payout_details"
              ? "Update"
              : "View"}
          </button>
        ),
      },
    ],
    [],
  );

  /** Same DataGrid chrome as Withdraw Transactions — not stacked account cards. */
  const columnWithdrawMethods = useMemo<GridColDef[]>(
    () => [
      { field: "rowIndex", headerName: "#", width: 44, sortable: false },
      {
        field: "bank_name",
        headerName: "Bank",
        width: 180,
        renderCell: (params) => {
          const value =
            typeof params.value === "string" && params.value.trim()
              ? params.value
              : "N/A";
          return (
            <span className="inline-flex min-w-0 items-center">
              <span className="truncate">{value}</span>
              <CopyButton value={value} />
            </span>
          );
        },
      },
      {
        field: "account_name",
        headerName: "Account Name",
        width: 220,
        renderCell: (params) => {
          const value =
            typeof params.value === "string" && params.value.trim()
              ? params.value
              : "";
          return (
            <div className="flex min-w-0 flex-col justify-center">
              <PayoutAccountNameCopy accountName={value} compact />
            </div>
          );
        },
      },
      {
        field: "account_no",
        headerName: "Account Number",
        width: 160,
        renderCell: (params) => {
          const raw = params.value;
          const value =
            raw == null || raw === "" ? "N/A" : String(raw).trim() || "N/A";
          return (
            <span className="inline-flex min-w-0 items-center">
              <span className="truncate">{value}</span>
              <CopyButton value={value} />
            </span>
          );
        },
      },
      {
        field: "method",
        headerName: "Method",
        width: 130,
        renderCell: (params) => (
          <span>{typeof params.value === "string" ? params.value : "—"}</span>
        ),
      },
      {
        field: "address",
        headerName: "Address",
        width: 180,
        sortable: false,
        renderCell: (params) => {
          const method = params.row?.method;
          if (method === "bank_transfer" || method == null || method === "") {
            return <span>—</span>;
          }
          const value =
            typeof params.value === "string" && params.value.trim()
              ? params.value
              : "N/A";
          return (
            <span className="inline-flex min-w-0 items-center">
              <span className="truncate">{value}</span>
              <CopyButton value={value} />
            </span>
          );
        },
      },
      {
        field: "is_default",
        headerName: "Default",
        width: 110,
        sortable: false,
        renderCell: (params) =>
          params.value ? (
            <span
              title="Default withdrawal method"
              className="bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="h-3.5 w-3.5"
                aria-hidden="true"
              >
                <path
                  fillRule="evenodd"
                  d="M16.704 5.29a1 1 0 0 1 .006 1.414l-7.5 7.6a1 1 0 0 1-1.42.006l-3.5-3.5a1 1 0 1 1 1.414-1.414l2.79 2.79 6.796-6.89a1 1 0 0 1 1.414-.006Z"
                  clipRule="evenodd"
                />
              </svg>
              Default
            </span>
          ) : (
            <span className="text-gray-400 dark:text-gray-500">—</span>
          ),
      },
    ],
    [],
  );

  /** Same DataGrid chrome as All Conversions — not a bespoke HTML table. */
  const columnTrackingLinks = useMemo<GridColDef[]>(
    () => [
      {
        field: "source",
        headerName: "Source",
        width: 260,
        sortable: false,
        renderCell: (params) => (
          <div className="flex flex-col items-start gap-1 py-1 sm:flex-row sm:items-center sm:gap-2">
            <span className="text-head-sm-desc inline-flex rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-800 dark:bg-white/[0.02] dark:text-gray-300">
              {trackingLinkSourceLabel(String(params.row.source ?? ""))}
            </span>
            <span className="whitespace-nowrap text-gray-800 dark:text-white/90">
              {String(params.row.offerName ?? "")}
            </span>
          </div>
        ),
      },
      {
        field: "clicks",
        headerName: "Clicks",
        width: 90,
        align: "center",
        headerAlign: "center",
      },
      {
        field: "deeplink",
        headerName: "Tracking link",
        flex: 1,
        minWidth: 280,
        sortable: false,
        renderCell: (params) => {
          const href =
            typeof params.value === "string"
              ? params.value
              : String(params.value ?? "");
          if (!href) return <span>—</span>;
          return (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-600 dark:text-brand-400 break-all hover:underline"
            >
              {href}
            </a>
          );
        },
      },
      {
        field: "createDate",
        headerName: "Created",
        width: 140,
        renderCell: (params) => <StackedDateTime value={params.value} />,
      },
      {
        field: "updateDate",
        headerName: "Updated",
        width: 140,
        renderCell: (params) => <StackedDateTime value={params.value} />,
      },
    ],
    [],
  );

  // System fee % (e.g. 30 = 30%) — split between GGC and the user. The same
  // formula drives the Approved/Pending/Rejected totals lower on this page,
  // so showing it per-row keeps the table consistent with those numbers.
  const systemFeePct = Number(withdrawDetail?.fee?.system ?? 0);
  const rowsData =
    withdrawDetail?.allConversions?.map((item, index) => ({
      ...item,
      rowIndex: index + 1,
      systemFeePct,
    })) || [];

  const rowsDataWithdraw =
    withdrawDetail?.withdrawList?.map((item, index) => ({
      ...item,
      rowIndex: index + 1,
    })) || [];

  const rowsDataWithdrawMethods =
    withdrawDetail?.withdrawMethods?.map((item, index) => ({
      ...item,
      rowIndex: index + 1,
    })) || [];

  const trackingLinksUserId =
    withdrawDetail?.user?._id ?? (typeof id === "string" ? id : "");
  // The member's most recent 100 tracking links (#2882); the full history is
  // on Brands Management → User tracking link.
  const trackingLinksQ = useQuery({
    queryKey: ["admin", "tracking-links", "user", trackingLinksUserId],
    queryFn: () =>
      getTrackingLinks({ userId: trackingLinksUserId, page: 1, limit: 100 }),
    enabled: Boolean(trackingLinksUserId) && activeTab === "conversion",
  });
  const userDeeplinks = trackingLinksQ.data?.data ?? [];

  const rowsDataTrackingLinks = useMemo(
    () => userDeeplinks.map((d) => ({ ...d, _id: d.id })),
    [userDeeplinks],
  );

  const viewEmails = useMemo(
    () => normalizeUserEmails(withdrawDetail?.user),
    [withdrawDetail?.user],
  );
  const viewMobiles = useMemo(
    () => normalizeUserMobiles(withdrawDetail?.user),
    [withdrawDetail?.user],
  );

  /**
   * Legacy MyCashback email held on the GoGoCash record since the migration.
   * Shown so support can see what the record actually holds rather than
   * guessing from lookalike addresses — deliberately rendered apart from the
   * verified email list, because it is neither a link nor proof of ownership.
   */
  const legacyMyCashbackEmail = withdrawDetail?.user?.emailMcb?.trim() ?? "";

  /**
   * Whether an operator has explicitly recorded a MyCashback link for this
   * account. Read from the API flag, which resolves `mycashback_linked_ids`
   * through the same authority the money path uses — never inferred from the
   * `/admin/get-mycashback-user` response, which returns the MyCashback row
   * itself on an unclaimed account and would read as a link that is not there.
   *
   * Absence of the badge IS the statement that no link exists. That is why the
   * section carries no prose disclaimer: the badge reports the persisted fact,
   * where a caption could only describe it.
   */
  const isMyCashbackLinked = withdrawDetail?.user?.hasLinkedMyCashback === true;

  /**
   * The LINKED MyCashback account's own phone number.
   *
   * Unlike the legacy email — which sits on the GoGoCash record whether or not
   * a link exists — there is no `phone_mcb` column, so the only MyCashback
   * number available belongs to the linked account itself. It is therefore
   * gated on `isMyCashbackLinked`: without a link there is no account whose
   * number this would be, and on an UNCLAIMED MyCashback page the same query
   * returns that account's own row, which must not be presented as a GoGoCash
   * user's linked number.
   *
   * Labelled "(legacy record)" to match the email row: the founder's call is
   * that both captions read as one note about legacy MyCashback data, and the
   * Linked badge — not the caption — is what states whether a link exists. The
   * gate below therefore no longer carries any labelling meaning; it remains
   * only because the value is READ FROM the linked account, so there is nothing
   * to show without one, and on an unclaimed MyCashback page it would merely
   * repeat the number already listed above.
   */
  const linkedMyCashbackPhone = isMyCashbackLinked
    ? (myCashbackUser?.phoneNumber?.trim() ?? "")
    : "";

  const withdrawUserId =
    withdrawDetail?.user?._id ?? (typeof id === "string" ? id : "") ?? "";
  // #3478: the sign-in log reads the member's own id only, once the detail
  // has answered. The route may hold a MyCashback id, and reading with it
  // first would read (and log a read) twice.
  const signInsUserId = withdrawDetail?.user?._id ?? "";

  // Per-user membership for the User Info tab (looked up by username, matched
  // back to this user id). Mirrors how Subscription data is fetched per-user.
  const { data: userMembershipResp } = useQuery({
    queryKey: ["admin", "membership", "withdraw-detail", withdrawUserId],
    queryFn: () =>
      getMembershipUsers({
        page: 1,
        limit: 20,
        search: withdrawDetail?.user?.username ?? "",
      }),
    enabled:
      Boolean(withdrawDetail?.user?.username) &&
      (activeTab === "user" || activeTab === "subscription"),
  });
  const userMembership =
    (userMembershipResp?.data ?? []).find(
      (m: UserMembership) => m.userId === withdrawUserId,
    ) ?? null;

  const beginEditUser = useCallback(() => {
    const u = withdrawDetail?.user;
    if (!u) return;
    const raw = u.birthdate ?? "";
    let birthIso = "";
    if (raw) {
      birthIso = /^\d{4}-\d{2}-\d{2}/.test(raw)
        ? raw.slice(0, 10)
        : (() => {
            try {
              return new Date(raw).toISOString().slice(0, 10);
            } catch {
              return "";
            }
          })();
    }
    const emails = normalizeUserEmails(u);
    const mobiles = normalizeUserMobiles(u);
    setEditInitialEmails(
      new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean)),
    );
    setEditInitialMobiles(
      new Set(mobiles.map((m) => m.trim()).filter(Boolean)),
    );
    const emailRows =
      emails.length > 0
        ? emails.map((value) => createContactRow(value))
        : [createContactRow("")];
    const mobileRows =
      mobiles.length > 0
        ? mobiles.map((value) => createContactRow(value))
        : [createContactRow("")];
    const loadedDraft: WithdrawUserEditDraft = {
      emailRows,
      mobileRows,
      // The Username box (#5314): the API sends no full name.
      fullName: u.username ?? "",
      // #5361: "male" opens as Male; an unknown value as itself.
      gender: genderSelectStart(u.gender),
      birthdate: birthIso,
    };
    setUserDraft(loadedDraft);
    setUserEditSnapshot(buildUserEditSnapshot(loadedDraft));
    setUserSaveError(null);
    setEditingUser(true);
  }, [withdrawDetail?.user]);

  useEffect(() => {
    openedEditFromQueryRef.current = false;
  }, [id]);

  useEffect(() => {
    // #4422: no editor for an erased member, as the Edit user button is off;
    // the API refuses the save as well.
    if (
      !editUserFromQuery ||
      !withdrawDetail?.user ||
      withdrawDetail.user.anonymizedAt
    ) {
      return;
    }
    if (openedEditFromQueryRef.current) return;
    openedEditFromQueryRef.current = true;
    setActiveTab("user");
    beginEditUser();
  }, [editUserFromQuery, withdrawDetail?.user, beginEditUser]);

  useEffect(() => {
    // #4422: a summary cached before the purge (the cache lives 30 minutes)
    // can open the editor; close it once the refetch reports the erasure.
    if (withdrawDetail?.user?.anonymizedAt) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- close the editor once a refetch reports the erasure
      setEditingUser(false);
    }
  }, [withdrawDetail?.user?.anonymizedAt]);

  const cancelEditUser = () => {
    setEditingUser(false);
    setUserSaveError(null);
  };

  const userContactSavePlan = buildWithdrawUserContactSavePlan(
    userDraft,
    editInitialEmails,
    editInitialMobiles,
  );
  const currentUserEditSnapshot = buildUserEditSnapshot(userDraft);
  const usernameToSave = userEditSnapshot
    ? usernameForSave(userEditSnapshot.fullName, userDraft.fullName)
    : undefined;
  // #5361: sent only when changed; the loaded birth date is a lossy copy.
  const genderToSave = userEditSnapshot
    ? profileFieldForSave(userEditSnapshot.gender, userDraft.gender)
    : undefined;
  const birthdateToSave = userEditSnapshot
    ? profileFieldForSave(userEditSnapshot.birthdate, userDraft.birthdate)
    : undefined;
  const saveableUserEditSnapshot = userEditSnapshot
    ? {
        ...currentUserEditSnapshot,
        emails: userContactSavePlan.emails ?? userEditSnapshot.emails,
        mobiles: userContactSavePlan.mobiles ?? userEditSnapshot.mobiles,
        fullName: usernameToSave ?? userEditSnapshot.fullName,
      }
    : currentUserEditSnapshot;
  const userEditDirty = userEditSnapshot
    ? isDirty(saveableUserEditSnapshot, userEditSnapshot)
    : false;
  const deferredContactLabel = userContactSavePlan.deferredChannels
    .map((channel) => (channel === "mobile" ? "phone" : channel))
    .join(" and ");

  const saveUserEdit = async () => {
    if (!withdrawUserId) return;
    setUserSaveError(null);
    setSavingUser(true);
    try {
      await updateWithdrawUserProfile({
        userId: withdrawUserId,
        ...(userContactSavePlan.emails !== undefined
          ? { emails: userContactSavePlan.emails }
          : {}),
        ...(userContactSavePlan.mobiles !== undefined
          ? { mobiles: userContactSavePlan.mobiles }
          : {}),
        ...(usernameToSave !== undefined ? { fullName: usernameToSave } : {}),
        ...(genderToSave !== undefined ? { gender: genderToSave } : {}),
        ...(birthdateToSave !== undefined
          ? { birthdate: birthdateToSave }
          : {}),
      });
      await fetchWithdrawDetail();
      setEditingUser(false);
      toast.success(
        deferredContactLabel
          ? `Changes saved. Unverified ${deferredContactLabel} changes were not saved.`
          : "Changes saved.",
      );
    } catch (e: unknown) {
      setUserSaveError(getApiErrorMessage(e, "Failed to save changes"));
    } finally {
      setSavingUser(false);
    }
  };

  // #4422: the deletion state comes from the member summary (#4066).
  const isUserDataDeleted = Boolean(withdrawDetail?.user?.anonymizedAt);
  const deletionNotice = userDataDeletionNotice(withdrawDetail?.user);

  const handleDeleteUserData = async () => {
    if (!withdrawUserId) return;
    if (deleteConfirmText.trim() !== DELETE_USER_DATA_CONFIRM_PHRASE) return;
    setDeleteUserDataError(null);
    setDeleteUserDataLoading(true);
    try {
      const result = await deleteWithdrawUserData({ userId: withdrawUserId });
      const notice = userDataDeletionToast(result);
      if (notice.started) {
        toast.success(notice.message);
      } else {
        toast(notice.message);
      }
      setDeleteConfirmText("");
      await Promise.all([fetchWithdrawDetail(), fetchMCBDetail()]);
      void queryClient.invalidateQueries({
        queryKey: ["admin", "subscription", "withdraw-detail", withdrawUserId],
      });
    } catch (e: unknown) {
      setDeleteUserDataError(
        getApiErrorMessage(e, "Failed to delete user data"),
      );
    } finally {
      setDeleteUserDataLoading(false);
    }
  };

  return (
    <>
      <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.03]">
        {/* Tabs */}
        <div className="border-b border-gray-200 dark:border-gray-800">
          <nav
            className="-mb-px flex flex-wrap gap-1 overflow-x-auto sm:gap-2"
            aria-label="Tabs"
          >
            {visibleTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              const danger = tab.id === "deleteData";
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`focus:ring-brand-500 rounded-t-lg border-b-2 px-4 py-3 text-sm font-medium whitespace-nowrap transition-colors duration-150 focus:ring-2 focus:ring-offset-2 focus:outline-none dark:focus:ring-offset-gray-900 ${
                    isActive
                      ? danger
                        ? "border-error-600 bg-error-50/90 text-error-800 hover:bg-error-50 hover:text-error-900 dark:border-error-500 dark:bg-error-950/40 dark:text-error-200 dark:hover:bg-error-950/60 dark:hover:text-error-100"
                        : "border-brand-600 bg-brand-50/80 text-brand-700 hover:bg-brand-50 hover:text-brand-800 dark:border-brand-400 dark:bg-brand-900/30 dark:text-brand-300 dark:hover:bg-brand-900/40 dark:hover:text-brand-200"
                      : danger
                        ? "text-error-700/90 hover:bg-error-50 hover:text-error-900 dark:text-error-400/90 dark:hover:bg-error-950/30 dark:hover:text-error-300 border-transparent"
                        : "border-transparent text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700/50 dark:hover:text-gray-200"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Tab content */}
        <div className="min-w-0 pt-4">
          {activeTab === "user" && (
            <div className="space-y-6 rounded-lg bg-gray-50 p-4 dark:bg-white/[0.02]">
              <div>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    User Info
                  </h3>
                  {!editingUser ? (
                    <SecondaryButton
                      onClick={beginEditUser}
                      disabled={!withdrawDetail?.user || isUserDataDeleted}
                    >
                      Edit user
                    </SecondaryButton>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <ControlButton
                        role="secondary"
                        onClick={cancelEditUser}
                        disabled={savingUser}
                      >
                        Cancel
                      </ControlButton>
                      <ControlButton
                        onClick={() => void saveUserEdit()}
                        disabled={
                          savingUser || !withdrawUserId || !userEditDirty
                        }
                      >
                        {savingUser ? "Saving…" : "Save changes"}
                      </ControlButton>
                    </div>
                  )}
                </div>

                {userSaveError && (
                  <p className="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                    {userSaveError}
                  </p>
                )}
                {editingUser && deferredContactLabel && (
                  <p className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
                    Unverified {deferredContactLabel} changes will not be saved.
                    You can still save other profile fields and verified contact
                    changes.
                  </p>
                )}

                {!editingUser ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="rounded-lg border border-gray-200 bg-white/80 p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                        <h4 className="mb-3 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                          User ID
                        </h4>
                        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                          <span className="min-w-0 font-mono break-all">
                            {withdrawDetail?.user?._id ?? (id as string) ?? "—"}
                          </span>
                          <CopyButton
                            value={
                              withdrawDetail?.user?._id ?? (id as string) ?? ""
                            }
                          />
                        </div>
                      </div>
                      <div className="rounded-lg border border-gray-200 bg-white/80 p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                        <h4 className="mb-3 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                          Wallet
                        </h4>
                        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                          <span className="min-w-0 font-mono break-all">
                            {withdrawDetail?.user?.wallet ?? "—"}
                          </span>
                          <CopyButton
                            value={withdrawDetail?.user?.wallet || ""}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="rounded-lg border border-gray-200 bg-white/80 p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                        <div className="mb-3 flex items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                            Email addresses
                          </h4>
                          <VerifiedPill
                            verified={withdrawDetail?.user?.emailVerified}
                            label="Email"
                          />
                        </div>
                        {viewEmails.length === 0 ? (
                          <p className="text-sm text-gray-500 dark:text-gray-400">
                            —
                          </p>
                        ) : (
                          <ol className="list-none space-y-2.5 p-0">
                            {viewEmails.map((em, i) => (
                              <li
                                key={`wd-email-${i}`}
                                className="flex flex-wrap items-center gap-2 text-sm text-gray-800 dark:text-gray-200"
                              >
                                <span className="inline-flex h-6 min-w-[1.5rem] items-center justify-center rounded bg-gray-100 text-xs font-medium text-gray-600 dark:bg-white/[0.02] dark:text-gray-300">
                                  {i + 1}
                                </span>
                                <span className="min-w-0 break-all">{em}</span>
                                <CopyButton value={em} />
                              </li>
                            ))}
                          </ol>
                        )}
                        {legacyMyCashbackEmail ? (
                          <div className="mt-3 border-t border-gray-200 pt-3 dark:border-gray-800">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                                MyCashback email (legacy record)
                              </p>
                              {isMyCashbackLinked ? (
                                <CheckPill title="An operator has explicitly linked a MyCashback account to this user">
                                  Linked
                                </CheckPill>
                              ) : null}
                            </div>
                            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                              <span className="min-w-0 break-all">
                                {legacyMyCashbackEmail}
                              </span>
                              <CopyButton value={legacyMyCashbackEmail} />
                            </p>
                          </div>
                        ) : null}
                      </div>
                      <div className="rounded-lg border border-gray-200 bg-white/80 p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                        <div className="mb-3 flex items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                            Phone numbers
                          </h4>
                          <VerifiedPill
                            verified={withdrawDetail?.user?.phoneVerified}
                            label="Phone"
                          />
                        </div>
                        {viewMobiles.length === 0 ? (
                          <p className="text-sm text-gray-500 dark:text-gray-400">
                            —
                          </p>
                        ) : (
                          <ol className="list-none space-y-2.5 p-0">
                            {viewMobiles.map((m, i) => (
                              <li
                                key={`wd-mobile-${i}`}
                                className="flex flex-wrap items-center gap-2 text-sm text-gray-800 dark:text-gray-200"
                              >
                                <span className="inline-flex h-6 min-w-[1.5rem] items-center justify-center rounded bg-gray-100 text-xs font-medium text-gray-600 dark:bg-white/[0.02] dark:text-gray-300">
                                  {i + 1}
                                </span>
                                <span className="min-w-0 font-mono break-all">
                                  {formatPhoneDisplay(m)}
                                </span>
                                {/* Copies the RAW stored value: a formatted
                                    number pasted into admin search matches
                                    nothing, since search compares what is
                                    stored. */}
                                <CopyButton value={m} />
                              </li>
                            ))}
                          </ol>
                        )}
                        {linkedMyCashbackPhone ? (
                          <div className="mt-3 border-t border-gray-200 pt-3 dark:border-gray-800">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                                MyCashback phone (legacy record)
                              </p>
                              <CheckPill title="An operator has explicitly linked a MyCashback account to this user">
                                Linked
                              </CheckPill>
                            </div>
                            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                              <span className="min-w-0 font-mono break-all">
                                {formatPhoneDisplay(linkedMyCashbackPhone)}
                              </span>
                              <CopyButton value={linkedMyCashbackPhone} />
                            </p>
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <AdminMyCashbackLinkCard
                      userId={withdrawUserId}
                      linked={isMyCashbackLinked}
                      showMockOtpHint={showMockOtpHint}
                      onLinked={() => {
                        void queryClient.invalidateQueries({
                          queryKey: ["getWithdrawDetail", id],
                        });
                        void queryClient.invalidateQueries({
                          queryKey: ["mycashbackUserProfile"],
                        });
                      }}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        <span className="font-medium text-gray-800 dark:text-gray-200">
                          User ID:
                        </span>{" "}
                        {withdrawUserId || "—"}
                        <CopyButton value={withdrawUserId} />
                      </p>
                      <p className="mt-1 text-xs text-gray-500 dark:text-gray-500">
                        User ID cannot be changed from this screen.
                      </p>
                    </div>

                    <WithdrawUserContactEditor
                      userId={withdrawUserId}
                      showMockOtpHint={showMockOtpHint}
                      userDraft={userDraft}
                      setUserDraft={setUserDraft}
                      initialEmails={editInitialEmails}
                      initialMobiles={editInitialMobiles}
                      initialEmailVerified={
                        withdrawDetail?.user?.emailVerified === true
                      }
                      initialMobileVerified={
                        withdrawDetail?.user?.phoneVerified === true
                      }
                    />

                    <div>
                      <Label htmlFor="wd-user-username">Username</Label>
                      <Input
                        id="wd-user-username"
                        autoComplete="off"
                        maxLength={200}
                        value={userDraft.fullName}
                        onChange={(e) =>
                          setUserDraft((d) => ({
                            ...d,
                            fullName: e.target.value,
                          }))
                        }
                        className="h-11"
                      />
                    </div>
                    <div>
                      <Label htmlFor="wd-user-gender">Gender</Label>
                      <select
                        id="wd-user-gender"
                        value={userDraft.gender}
                        onChange={(e) =>
                          setUserDraft((d) => ({
                            ...d,
                            gender: e.target.value,
                          }))
                        }
                        className="focus:border-brand-500 focus:ring-brand-500/20 dark:focus:border-brand-400 dark:focus:ring-brand-400/25 h-11 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-900 focus:ring-2 focus:outline-none dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                      >
                        <option value="">Select gender</option>
                        {genderSelectOptions(
                          userEditSnapshot?.gender ?? "",
                        ).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <Label htmlFor="wd-user-birthdate">Birth date</Label>
                      <DatePicker
                        id="wd-user-birthdate"
                        ariaLabel="Birth date"
                        value={userDraft.birthdate}
                        clearable
                        onValueChange={(next) =>
                          setUserDraft((d) => ({ ...d, birthdate: next }))
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              {!editingUser && (
                <>
                  {(() => {
                    const wu = withdrawDetail?.user;
                    if (!wu) return null;
                    const fmtIso = (s?: string) =>
                      s ? formatDateTime(s, { fallback: s }) : "—";
                    const fullName =
                      wu.fullName?.trim() ||
                      [wu.firstName, wu.lastName].filter(Boolean).join(" ");
                    // Fall back to the MyCashback document for identifiers the
                    // GoGoCash user record does not carry (see
                    // myCashbackSummaryFallback).
                    const summaryBuyerId =
                      wu.buyerId ?? myCashbackSummaryFallback.buyerId;
                    const summaryPublisherId =
                      wu.publisherId ?? myCashbackSummaryFallback.publisherId;
                    // GoGoCash-only standing metrics do not exist for a
                    // MyCashback-only account — say so instead of "—".
                    const standingNotApplicable = isMyCashbackContext
                      ? "Not applicable (MyCashback account)"
                      : "—";
                    return (
                      <div>
                        <h3 className="mb-3 text-sm font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                          General information
                        </h3>
                        <div className="rounded-lg border border-gray-200 bg-white/80 p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                          {/* Part 1 — Identity & address */}
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">First name:</span>{" "}
                              {wu.firstName ?? "—"}
                              {wu.firstName ? (
                                <CopyButton value={wu.firstName} />
                              ) : null}
                            </p>
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Last name:</span>{" "}
                              {wu.lastName ?? "—"}
                              {wu.lastName ? (
                                <CopyButton value={wu.lastName} />
                              ) : null}
                            </p>
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Full name:</span>{" "}
                              {fullName || "—"}
                              {fullName ? (
                                <CopyButton
                                  value={fullName}
                                  title="Copy full name"
                                />
                              ) : null}
                            </p>
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Username:</span>{" "}
                              {wu.username ?? "—"}
                              {wu.username ? (
                                <CopyButton value={wu.username} />
                              ) : null}
                            </p>
                            <p className="text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Birth date:</span>{" "}
                              {formatDate(wu.birthdate)}
                            </p>
                            <p className="text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Gender:</span>{" "}
                              {wu.gender ?? "—"}
                            </p>
                            <p className="text-sm text-gray-800 sm:col-span-2 dark:text-gray-200">
                              <span className="font-medium">Address:</span>{" "}
                              {wu.streetAddress ?? "—"}
                            </p>
                            <p className="text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">City:</span>{" "}
                              {wu.city ?? "—"}
                            </p>
                            <p className="text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Country:</span>{" "}
                              {wu.country ?? "—"}
                            </p>
                            <p className="text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Zip code:</span>{" "}
                              {wu.zipCode ?? "—"}
                            </p>
                          </div>

                          {/* Part 2 — Standing (pre-launch gated). The whole
                           * section is dropped when BOTH flags are off so no
                           * empty grid / doubled divider is left behind; each
                           * row is additionally gated by its own flag so a
                           * single-flag rollout shows only the live rows. */}
                          {subscriptionTabEnabled && (
                            <>
                              <hr className="my-4 border-gray-200 dark:border-gray-800" />

                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {isCreditScoreEnabled() && (
                                  <p className="text-sm text-gray-800 dark:text-gray-200">
                                    <span className="font-medium">
                                      Credit Score:
                                    </span>{" "}
                                    {wu.creditScore != null
                                      ? wu.creditScore
                                      : standingNotApplicable}
                                  </p>
                                )}
                                {isGoGoPassEnabled() && (
                                  <p className="flex items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                                    <span className="font-medium">
                                      Membership:
                                    </span>{" "}
                                    {userMembership ? (
                                      <span
                                        className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                                          userMembership.tierName ===
                                          "GoGoPass Plus"
                                            ? "bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200"
                                            : "bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-300"
                                        }`}
                                      >
                                        {userMembership.tierName}
                                      </span>
                                    ) : (
                                      standingNotApplicable
                                    )}
                                  </p>
                                )}
                                {isCreditScoreEnabled() && (
                                  <p className="flex items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                                    <span className="font-medium">
                                      Credit Tier:
                                    </span>{" "}
                                    {wu.creditScore != null ? (
                                      <span
                                        className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold capitalize ${CREDIT_TIER_BADGE[tierFromScore(wu.creditScore)]}`}
                                      >
                                        {tierFromScore(wu.creditScore)}
                                      </span>
                                    ) : (
                                      standingNotApplicable
                                    )}
                                  </p>
                                )}
                                {isGoGoPassEnabled() && (
                                  <p className="flex items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                                    <span className="font-medium">
                                      Subscription:
                                    </span>{" "}
                                    {withdrawDetail?.user?.subscriptionPlan ? (
                                      <span
                                        className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${CYCLE_BADGE[planCycle(withdrawDetail.user.subscriptionPlan)]}`}
                                      >
                                        {
                                          CYCLE_LABEL[
                                            planCycle(
                                              withdrawDetail.user
                                                .subscriptionPlan,
                                            )
                                          ]
                                        }
                                      </span>
                                    ) : (
                                      standingNotApplicable
                                    )}
                                  </p>
                                )}
                              </div>
                            </>
                          )}

                          <hr className="my-4 border-gray-200 dark:border-gray-800" />

                          {/* Part 3 — Account metadata */}
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">
                                Account created:
                              </span>{" "}
                              {fmtIso(
                                wu.createdAt ??
                                  (isMyCashbackAccount
                                    ? myCashbackSummaryFallback.createdAt
                                    : undefined),
                              )}
                            </p>
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Last updated:</span>{" "}
                              {fmtIso(
                                wu.updatedAt ??
                                  (isMyCashbackAccount
                                    ? myCashbackSummaryFallback.updatedAt
                                    : undefined),
                              )}
                            </p>
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Buyer ID:</span>{" "}
                              {summaryBuyerId ?? "—"}
                              {summaryBuyerId ? (
                                <CopyButton value={summaryBuyerId} />
                              ) : null}
                            </p>
                            <p className="flex flex-wrap items-center gap-1 text-sm text-gray-800 dark:text-gray-200">
                              <span className="font-medium">Publisher ID:</span>{" "}
                              {summaryPublisherId ?? "—"}
                              {summaryPublisherId ? (
                                <CopyButton value={summaryPublisherId} />
                              ) : null}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  <MyCashbackProfileSection
                    loading={myCashbackLoading}
                    error={myCashbackError}
                    user={myCashbackUser}
                  />
                </>
              )}
            </div>
          )}

          {activeTab === "subscription" && subscriptionTabEnabled && (
            <UserActiveBenefits
              withdrawUserId={withdrawUserId}
              username={withdrawDetail?.user?.username ?? ""}
              scrollToScoring={searchParams.get("section") === "scoring"}
            />
          )}

          {activeTab === "conversion" && (
            <>
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Cashback Wallet
                </h2>
                {!showWalletEdit && (
                  <SecondaryButton onClick={() => setShowWalletEdit(true)}>
                    Adjust Wallet
                  </SecondaryButton>
                )}
              </div>
              <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-white/[0.03]">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-300">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M1 4a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V4Zm12 4a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM4 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm13-1a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM1.75 14.5a.75.75 0 0 0 0 1.5c4.417 0 8.693.603 12.749 1.73 1.111.309 2.251-.512 2.251-1.696v-.784a.75.75 0 0 0-1.5 0v.784a.272.272 0 0 1-.35.25A49.043 49.043 0 0 0 1.75 14.5Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    Total earned cashback
                  </div>
                  <p className="mt-1 text-base font-semibold text-gray-900 dark:text-white">
                    {`${formatCutAmount(totalEarnedCashback(withdrawDetail))} THB`}
                  </p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-500/25 dark:bg-emerald-500/10">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path d="M1 4.25a3.733 3.733 0 0 1 2.25-.75h13.5c.844 0 1.623.279 2.25.75A2.25 2.25 0 0 0 16.75 2H3.25A2.25 2.25 0 0 0 1 4.25ZM1 7.25a3.733 3.733 0 0 1 2.25-.75h13.5c.844 0 1.623.279 2.25.75A2.25 2.25 0 0 0 16.75 5H3.25A2.25 2.25 0 0 0 1 7.25ZM7 8a1 1 0 0 1 1 1 2 2 0 1 0 4 0 1 1 0 0 1 1-1h3.75A2.25 2.25 0 0 1 19 10.25v5.5A2.25 2.25 0 0 1 16.75 18H3.25A2.25 2.25 0 0 1 1 15.75v-5.5A2.25 2.25 0 0 1 3.25 8H7Z" />
                    </svg>
                    GoGoCash withdrawable
                  </div>
                  <p className="mt-1 text-base font-semibold text-emerald-800 dark:text-emerald-300">
                    {ggcWithdrawableDisplay({
                      netAmountTHB: ggcWithdrawable?.netAmountTHB,
                      isPending: ggcWithdrawablePending,
                      isError: ggcWithdrawableError,
                    })}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMcbDetail(true)}
                  title="View MyCashback Wallet"
                  className="border-brand-200 bg-brand-50 hover:bg-brand-100 dark:border-brand-500/25 dark:bg-brand-500/10 dark:hover:bg-brand-500/15 w-full cursor-pointer rounded-lg border p-3 text-left transition"
                >
                  <div className="text-brand-700 dark:text-brand-400 flex items-center gap-1.5 text-xs font-medium">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path d="M1 4.25a3.733 3.733 0 0 1 2.25-.75h13.5c.844 0 1.623.279 2.25.75A2.25 2.25 0 0 0 16.75 2H3.25A2.25 2.25 0 0 0 1 4.25ZM1 7.25a3.733 3.733 0 0 1 2.25-.75h13.5c.844 0 1.623.279 2.25.75A2.25 2.25 0 0 0 16.75 5H3.25A2.25 2.25 0 0 0 1 7.25ZM7 8a1 1 0 0 1 1 1 2 2 0 1 0 4 0 1 1 0 0 1 1-1h3.75A2.25 2.25 0 0 1 19 10.25v5.5A2.25 2.25 0 0 1 16.75 18H3.25A2.25 2.25 0 0 1 1 15.75v-5.5A2.25 2.25 0 0 1 3.25 8H7Z" />
                    </svg>
                    MyCashback Wallet
                  </div>
                  <p className="mt-1 text-base font-semibold text-blue-800 dark:text-blue-300">
                    {mcbWallet.headline}
                  </p>
                  {/*
                    The headline is what is LEFT. Saying so under it is the
                    whole point of the breakdown: without a caption and the
                    three parts, a member whose balance dropped 565.09 -> 165.09
                    the moment they requested a withdrawal read as a wallet that
                    had already been paid out.
                  */}
                  {mcbWallet.hasAmount && (
                    <p className="text-brand-700 dark:text-brand-400 text-head-sm-desc font-medium">
                      {mcbWallet.caption}
                    </p>
                  )}
                  {mcbWallet.breakdown.length > 0 && (
                    <div className="border-brand-200 dark:border-brand-500/25 mt-2 space-y-0.5 border-t pt-2">
                      {mcbWallet.breakdown.map((line) => (
                        <div
                          key={line.label}
                          className="text-head-sm-desc flex items-baseline justify-between gap-2"
                        >
                          <span className="text-brand-700 dark:text-brand-400">
                            {line.label}
                          </span>
                          <span className="text-brand-900 dark:text-brand-300 font-medium">
                            {line.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </button>
              </div>
              {canResolveCashback && (
                <CashbackApprovalNotice
                  requests={cashbackRequests}
                  resolvingId={resolvingId}
                  onResolve={resolveRequest}
                />
              )}
              {showWalletEdit && (
                <UserWalletPanel
                  userId={routeUserId}
                  onAdjusted={() => void fetchWithdrawDetail()}
                  onClose={() => setShowWalletEdit(false)}
                />
              )}
              {/* #3481: the member's open claims (New and Submitted). */}
              <Divider className="!my-8 !border-gray-200 dark:!border-gray-700" />
              <MemberOpenClaims userId={routeUserId} />
              <Divider className="!my-8 !border-gray-200 dark:!border-gray-700" />
              <h2 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">
                All Conversions
              </h2>
              <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-500/25 dark:bg-emerald-500/10">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.857-9.809a.75.75 0 0 0-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 1 0-1.06 1.061l2.5 2.5a.75.75 0 0 0 1.137-.089l4-5.5Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    Approved
                  </div>
                  <p className="mt-1 text-base font-semibold text-emerald-800 dark:text-emerald-300">
                    {formatCutAmount(
                      withdrawDetail?.totalsByStatusAndCurrency?.find(
                        (item) => item.status === "approved",
                      )?.totalTHB,
                      "0",
                    )}{" "}
                    THB
                  </p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-500/25 dark:bg-amber-500/10">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-13a.75.75 0 0 0-1.5 0v5c0 .414.336.75.75.75h4a.75.75 0 0 0 0-1.5h-3.25V5Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    Pending
                  </div>
                  <p className="mt-1 text-base font-semibold text-amber-800 dark:text-amber-300">
                    {formatCutAmount(
                      // #5503: pending plus yet to consume, the open money.
                      memberPendingTHB(
                        withdrawDetail?.totalsByStatusAndCurrency,
                      ),
                      "0",
                    )}{" "}
                    THB
                  </p>
                </div>
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-500/25 dark:bg-red-500/10">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM8.28 7.22a.75.75 0 0 0-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 1 0 1.06 1.06L10 11.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L11.06 10l1.72-1.72a.75.75 0 0 0-1.06-1.06L10 8.94 8.28 7.22Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    Rejected
                  </div>
                  <p className="mt-1 text-base font-semibold text-red-800 dark:text-red-300">
                    {formatCutAmount(
                      withdrawDetail?.totalsByStatusAndCurrency?.find(
                        (item) => item.status === "rejected",
                      )?.totalTHB,
                      "0",
                    )}{" "}
                    THB
                  </p>
                </div>
              </div>
              <WithdrawDetailDataGrid
                rows={rowsData}
                columns={column}
                pageSizeOptions={[5, 10, 15, 20]}
              />
              {/* #3481: approved and rejected claims, tagged Claim. */}
              <MemberResolvedClaims userId={routeUserId} />
              <Divider className="!my-8 !border-gray-200 dark:!border-gray-700" />
              <div className="space-y-3">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Tracking links from offers, shops & brands
                  </h2>
                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                    Links this member opened from Shop Now, newest first.
                  </p>
                </div>
                {!withdrawDetail || trackingLinksQ.isLoading ? (
                  <div className="h-40 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]" />
                ) : trackingLinksQ.isError ? (
                  <p className="text-head-sm text-red-600 dark:text-red-500">
                    {
                      "Couldn't load this member's tracking links. Please refresh the page, or contact an administrator if it continues."
                    }
                  </p>
                ) : userDeeplinks.length === 0 ? (
                  <NoData>
                    This member has no tracking links yet.
                    <div className="mt-1">
                      Global tracking link admin:{" "}
                      <Link
                        href="/brands?tab=deeplink"
                        className="text-brand-600 dark:text-brand-400 underline"
                      >
                        User tracking link
                      </Link>{" "}
                      <span className="text-gray-400 dark:text-gray-500">
                        (Brands Management → User tracking link)
                      </span>
                    </div>
                  </NoData>
                ) : (
                  <WithdrawDetailDataGrid
                    rows={rowsDataTrackingLinks}
                    columns={columnTrackingLinks}
                    rowHeight={72}
                    pageSizeOptions={[5, 10, 15, 20]}
                  />
                )}
              </div>
            </>
          )}

          {activeTab === "withdraw" && (
            <>
              <h2 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">
                Withdraw Transactions
              </h2>
              <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {Object.keys(withdrawDetail?.withdrawSumByCurrency || {})
                  .filter((status) => status !== "approved")
                  .map((status) => {
                    const style =
                      WITHDRAW_STATUS_STYLE[status] ??
                      WITHDRAW_STATUS_STYLE_FALLBACK;
                    const byCurrency =
                      withdrawDetail?.withdrawSumByCurrency?.[status];
                    const label =
                      status === "pending" ? "Requested Withdraw" : status;
                    return (
                      <div
                        key={status}
                        className={`rounded-lg border p-3 ${style.card}`}
                      >
                        <div
                          className={`flex items-center gap-1.5 text-xs font-medium ${style.head}`}
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 20 20"
                            fill="currentColor"
                            className="h-4 w-4"
                            aria-hidden="true"
                          >
                            <path
                              fillRule="evenodd"
                              d={style.icon}
                              clipRule="evenodd"
                            />
                          </svg>
                          <span className="capitalize">{label}</span>
                        </div>
                        <p
                          className={`mt-1 text-base font-semibold ${style.value}`}
                        >
                          {byCurrency
                            ? Object.keys(byCurrency).map((currency) => (
                                <span key={currency}>
                                  {`${formatCutAmount(byCurrency[currency]?.netAmount)} ${currency} `}
                                </span>
                              ))
                            : "—"}
                        </p>
                      </div>
                    );
                  })}
                <div className="rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-white/[0.03]">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-300">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4 w-4"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM10 7a.75.75 0 0 1 .55.24l2.5 2.69a.75.75 0 1 1-1.1 1.02l-1.2-1.29V13a.75.75 0 0 1-1.5 0V9.66l-1.2 1.29a.75.75 0 1 1-1.1-1.02l2.5-2.69A.75.75 0 0 1 10 7Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    Total Withdrawn
                  </div>
                  <p className="mt-1 text-base font-semibold text-gray-900 dark:text-white">
                    {/* #3106: the sum of the cut lines, never rounded. */}
                    {withdrawDetail?.withdrawList
                      ? sumMoneyLines(
                          withdrawDetail.withdrawList
                            .filter((w) => isSettledWithdrawStatus(w.status))
                            .map((w) => w.amount_net ?? 0),
                        ).toFixed(2)
                      : "0"}{" "}
                    THB
                  </p>
                </div>
              </div>
              <WithdrawDetailDataGrid
                rows={rowsDataWithdraw}
                columns={columnWithdraw}
                rowHeight={80}
                pageSizeOptions={[5, 10, 15, 20]}
              />
              <Divider className="!my-8 !border-gray-200 dark:!border-gray-700" />
              <div>
                <h2 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">
                  Withdrawal Methods
                </h2>
                {rowsDataWithdrawMethods.length > 0 ? (
                  <WithdrawDetailDataGrid
                    rows={rowsDataWithdrawMethods}
                    columns={columnWithdrawMethods}
                    pageSizeOptions={[5, 10, 15, 20]}
                  />
                ) : (
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    No bank accounts
                  </p>
                )}
              </div>
            </>
          )}

          {activeTab === "login" && (
            <div>
              <h3 className="mb-3 text-sm font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                User log
              </h3>
              {/*
               * #3478: the member's sign-ins from the sign-in log, with dates,
               * an IP search and pages. It owns its read, made when the tab
               * opens, and nothing else on this page waits on it.
               */}
              {signInsUserId ? (
                <MemberSignInsTab userId={signInsUserId} />
              ) : null}
            </div>
          )}

          {/*
           * Who this member invited, and what those friends earned them. Owns
           * its own query and its own pop-up; nothing else on this page is
           * gated on it, and it fetches only once the tab is opened.
           */}
          {activeTab === "referrals" && withdrawUserId && (
            <UserReferralsTab userId={withdrawUserId} />
          )}

          {activeTab === "deleteData" && (
            <div className="space-y-5 rounded-xl border border-red-200 bg-red-50/40 p-4 sm:p-6 dark:border-red-900/50 dark:bg-red-950/20">
              <div>
                <h2 className="text-lg font-semibold text-red-900 dark:text-red-200">
                  Delete user data
                </h2>
                {/* What the API does (#4066): the member flow's own 30-day
                    schedule, then the nightly purge, which keeps money
                    records as they are. Not "the same way" as the app: the
                    app may file a closure payout, this path never does.
                    The purge erases at its first nightly run after the date,
                    so the words say "after the 30 days end", not "30 days
                    after the request" (CodeRabbit on #8893).
                    Pinned by WithdrawDetail.deleteUserData.test.tsx. */}
                <p className="mt-1 text-sm text-red-800/90 dark:text-red-300/90">
                  Starts the same 30-day account deletion as the app does: this
                  member&apos;s personal data is removed after the 30 days end.
                </p>
              </div>

              {deletionNotice ? (
                <div className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <p>{deletionNotice}</p>
                  {/* Only the member's own session can cancel
                      (POST /user/account-deletion/cancel); no admin route does.
                      A closed (merged) account has no session of its own:
                      signing in opens the kept account, and the cancel clears
                      only that account's own deletion (founder answer 3 B).
                      This page can't tell a closed account apart, so the
                      words cover both (CodeRabbit on #8893). */}
                  {!isUserDataDeleted ? (
                    <p>
                      To cancel, the member signs in to the app and taps Keep my
                      account before then. It can&apos;t be cancelled here. If
                      this account was merged into another one, a deletion
                      started on this account can&apos;t be cancelled at all:
                      signing in opens the other account.
                    </p>
                  ) : null}
                </div>
              ) : (
                <>
                  <ul
                    aria-label="What this deletion does"
                    className="list-disc space-y-1.5 pl-5 text-sm text-gray-700 dark:text-gray-300"
                  >
                    <li>
                      <strong>Removed after 30 days:</strong> their login,
                      profile and contact details, saved bank accounts, and
                      activity such as check-ins, saved items and support
                      messages.
                    </li>
                    <li>
                      <strong>Kept:</strong> money records (cashback and
                      withdrawals). Each withdrawal, paid or not, keeps the
                      account details recorded on it, such as the bank account
                      number and name.
                    </li>
                    <li>
                      <strong>Not paid out:</strong> any balance left in their
                      wallet. Ask them to withdraw it first.
                    </li>
                    <li>Accounts merged into this one are deleted with it.</li>
                    <li>
                      You can&apos;t cancel this here. Until the 30 days end,
                      only the member can, by signing in to the app and tapping
                      Keep my account. If this account was merged into another
                      one, no one can: signing in opens the other account.
                    </li>
                  </ul>
                  <div>
                    <Label className="mb-1.5 block text-gray-800 dark:text-gray-200">
                      Type{" "}
                      <span className="font-mono font-semibold text-red-700 dark:text-red-400">
                        {DELETE_USER_DATA_CONFIRM_PHRASE}
                      </span>{" "}
                      to confirm
                    </Label>
                    <Input
                      type="text"
                      autoComplete="off"
                      placeholder={DELETE_USER_DATA_CONFIRM_PHRASE}
                      value={deleteConfirmText}
                      onChange={(e) => {
                        setDeleteConfirmText(e.target.value);
                        setDeleteUserDataError(null);
                      }}
                      className="max-w-[280px]"
                    />
                  </div>
                  {deleteUserDataError ? (
                    <p className="text-sm text-red-600 dark:text-red-400">
                      {deleteUserDataError}
                    </p>
                  ) : null}
                  <ControlButton
                    role="danger"
                    disabled={
                      deleteUserDataLoading ||
                      !withdrawUserId ||
                      deleteConfirmText.trim() !==
                        DELETE_USER_DATA_CONFIRM_PHRASE
                    }
                    onClick={() => void handleDeleteUserData()}
                  >
                    {deleteUserDataLoading ? "Deleting…" : "Delete user data"}
                  </ControlButton>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <ModalWithdraw
        openModal={openModal}
        setOpenModal={setOpenModal}
        form={form}
        setForm={setForm}
        fetchData={() => {
          fetchWithdrawDetail();
          fetchMCBDetail();
        }}
      />
      <Modal
        isOpen={showMcbDetail}
        onClose={() => setShowMcbDetail(false)}
        labelledBy={mcbDetailTitleId}
        className="max-w-sm p-6"
      >
        {/*
          Named like the tile that opens it. pr-12 keeps the heading clear of
          the absolutely positioned close button.
        */}
        <h2
          ref={mcbHeadingRef}
          id={mcbDetailTitleId}
          tabIndex={-1}
          className="text-head-md pr-12 font-semibold text-gray-900 focus:outline-none dark:text-white"
        >
          MyCashback Wallet
        </h2>
        {/*
          #810 — an account no user is linked to has no withdrawable balance,
          because nobody is authorised to withdraw it. Say "unclaimed" rather
          than print the account's own balance: this figure is what an operator
          reads before adjudicating contested ownership and releasing a payout.
        */}
        {/*
          One live region, mounted with the dialog, so a screen reader hears
          the figures (or the failure) replace the loading line.
        */}
        <div aria-live="polite">
          {mcbModalBody === "accountUnlinked" ? (
            <p className="text-head-md-desc mt-3 text-gray-600 dark:text-gray-400">
              This MyCashback account is not linked to any GoGoCash user, so it
              has no withdrawable balance. Link it to a user before releasing a
              payout.
            </p>
          ) : mcbModalBody === "userUnlinked" ? (
            <p className="text-head-md-desc mt-3 text-gray-600 dark:text-gray-400">
              This member has no linked MyCashback account, so there is no
              MyCashback balance to withdraw. This is not the same as a zero
              balance — nobody is authorised to draw against MyCashback for this
              member.
            </p>
          ) : mcbModalBody === "loading" ? (
            /*
              Not folded into the unreadable body: a read still in flight is
              not a failed one, and telling an operator to retry a request that
              has not answered yet sends them clicking for nothing.
            */
            <p className="text-head-md-desc mt-3 text-gray-600 dark:text-gray-400">
              Loading the MyCashback balance…
            </p>
          ) : mcbModalBody === "unreadable" ? (
            /*
              Routed through the same resolver as the tile so the two can never
              contradict each other. These branches used to end in
              `?? "0"`, so a tile reading "Unavailable" opened a modal
              asserting a zero balance one click later — the more dangerous of
              the two, because the modal is the surface an operator opens to
              confirm what the tile said.

              aria-disabled rather than disabled while the retry is in flight:
              a disabled button drops keyboard focus.
            */
            <div className="mt-3 space-y-4">
              <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
                This member&apos;s MyCashback balance could not be read, so
                there is no figure to show. Retry before acting on it — an empty
                wallet and a failed read are not the same thing.
              </p>
              <ControlButton
                size="S"
                role="secondary"
                aria-disabled={MCBDetailFetching}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={() => {
                  if (MCBDetailFetching) return;
                  mcbFocusHeadingOnAnswer.current = true;
                  void fetchMCBDetail();
                }}
              >
                {MCBDetailFetching ? "Retrying…" : "Retry"}
              </ControlButton>
            </div>
          ) : (
            /*
              One list, so "Available" reads as the last line of the same
              breakdown the tile shows rather than as a separate claim. Figures
              are right-aligned in tabular digits so the column reads down like
              a statement.
            */
            <dl className="mt-4">
              {mcbWallet.breakdown.map((line) => (
                <div
                  key={line.label}
                  className="flex items-baseline justify-between gap-4 border-b border-gray-100 py-2 dark:border-gray-800"
                >
                  <dt className="text-head-md-desc text-gray-600 dark:text-gray-400">
                    {line.label}
                  </dt>
                  <dd className="text-head-md-desc font-medium text-gray-900 tabular-nums dark:text-white">
                    {line.value}
                  </dd>
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-4 pt-3">
                <dt className="text-head-sm font-semibold text-gray-900 dark:text-white">
                  Available
                </dt>
                <dd className="text-right">
                  <span className="text-head-md block font-semibold text-gray-900 tabular-nums dark:text-white">
                    {mcbWallet.headline}
                  </span>
                  <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                    {mcbWallet.caption}
                  </span>
                </dd>
              </div>
            </dl>
          )}
        </div>
      </Modal>
    </>
  );
};

export default WithdrawDetail;
