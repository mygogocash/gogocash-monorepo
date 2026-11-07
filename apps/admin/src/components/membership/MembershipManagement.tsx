"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { usePermissions } from "@/hooks/usePermissions";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  deleteMembershipTier,
  getMembershipStats,
  getMembershipTiers,
  getMembershipUsers,
} from "@/lib/api/adminModulesApi";
import type { MembershipTier, UserMembership } from "@/types/adminModules";
import { formatDate } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import { createTier, updateTier } from "@/redesign/membership/membershipApi";
import {
  TIER_PRICE_RULE,
  checkTierDraft,
  emptyTierDraft,
  tierChanges,
  tierUnchangedWords,
  type TierDraft,
  type TierDraftField,
  type TierWriteBody,
} from "@/redesign/membership/membershipModel";
import StatusTag from "@/components/ui/StatusTag";
import { ControlButton } from "@/components/ui/control/Control";
import PrimaryButton from "@/components/ui/button/PrimaryButton";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import SearchBar from "@/components/ui/button/SearchBar";
import { Modal } from "@/components/ui/modal";
import Input from "@/components/form/input/InputField";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import NoData from "@/components/common/NoData";
import MemberAdminCard from "@/components/membership/MemberAdminCard";
import SupportButton from "@/components/ui/button/SupportButton";
import toast from "react-hot-toast";
import { useEffect, useRef, useState } from "react";

const qk = {
  stats: ["admin", "membership", "stats"] as const,
  tiers: ["admin", "membership", "tiers"] as const,
  users: (
    p: number,
    s: string,
    tier: string | undefined,
    filter: string,
    status: string,
  ) => ["admin", "membership", "users", p, s, tier, filter, status] as const,
};

const DELETE_TIER_FAILED =
  "Couldn't remove the membership tier. Please try again, or contact an administrator if it continues.";
const SAVE_TIER_FAILED =
  "Couldn't save the membership tier. Please try again, or contact an administrator if it continues.";
/**
 * #5547 (house rule 11): a refusal that came with no words we can show (an
 * edge or Access page). Another try cannot change a refusal, so these offer
 * none; only a timeout or a rate limit keeps the words above.
 */
const SAVE_TIER_REFUSED =
  "Not saved: the server refused it without saying why. Ask an administrator.";
const DELETE_TIER_REFUSED =
  "Not removed: the server refused it without saying why. Ask an administrator.";
/**
 * #5547 (house rule 9): a tier save with no clear answer (a 5xx, an edge page,
 * a timeout, no answer) may have saved. The redesign page's words.
 */
const SAVE_TIER_UNCONFIRMED =
  "We could not confirm the save, so it may have been saved. The list is read again: check the tier before you save it again.";
/** A tier delete with no clear answer may have removed it, the same way. */
const DELETE_TIER_UNCONFIRMED =
  "We could not confirm the delete, so the tier may have been removed. The list is read again: check it before you delete the tier again.";
/** A field the API does not keep yet (#5547), in the redesign page's words. */
const WAITING_ON_SERVER = "Waiting on the server";
const OUTSIDE_THAILAND_TIERS =
  "Only admins whose markets include Thailand can change tiers: one THB tier list serves every country.";

/**
 * #5547 (house rule 3): every tier write (save, add, delete) runs under this
 * key, so the page keeps the others off while one runs, across remounts.
 */
const TIER_WRITE_KEY = ["admin", "membership", "tier-write"] as const;

/** One tier write: an Add sends the whole body, an Edit only its changes. */
type TierWrite = { popUp: number } & (
  | { id: null; body: TierWriteBody }
  | { id: string; body: Partial<TierWriteBody> }
);

function errorStatus(error: unknown): unknown {
  return (error as { status?: unknown } | null)?.status;
}

/** The admin client rejects with the response, so `status` is on the error. */
function isRefusal(error: unknown): boolean {
  const status = errorStatus(error);
  return typeof status === "number" && status >= 400 && status < 500;
}

/** A timeout or a rate limit: another try may work. */
function mayTryAgain(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 408 || status === 429;
}

/**
 * House rule 8 (#5547): focus fell to the page body, or nowhere, so moving it
 * takes nothing from the admin.
 */
function focusOnBody(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

/** A save refused below 500: the server's words, or what fits its status. */
function saveRefusalWords(error: unknown): string {
  return getApiErrorMessage(
    error,
    mayTryAgain(error) ? SAVE_TIER_FAILED : SAVE_TIER_REFUSED,
  );
}

/**
 * #4367: a delete refused below 500 says why in the server's words (members
 * on the tier, or the tier RevenueCat maps), or what fits its status. A 5xx
 * or no answer may have removed the tier instead (#5547, `delTier`).
 */
function deleteRefusalWords(error: unknown): string {
  return getApiErrorMessage(
    error,
    mayTryAgain(error) ? DELETE_TIER_FAILED : DELETE_TIER_REFUSED,
  );
}

/** A stored amount as the pop-up shows it: "" when there is no number. */
function amountText(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : "";
}

/**
 * #5547: the pop-up edits the redesign page's draft, so a save goes through
 * its mapping to the API's own fields (`checkTierDraft`). An amount the read
 * has no number for opens empty, so the check asks for one, never a faked 0.
 * The draft has no benefits: the pop-up does not show them, so an edit never
 * sends them (`tierChanges`), and an add sends none.
 */
function tierDraftOf(tier: MembershipTier): TierDraft {
  return {
    name: tier.name,
    isOn: tier.isActive,
    gives: "",
    monthlyPrice: amountText(tier.storedPrice),
    cashbackPercent: amountText(tier.storedCashbackRate),
  };
}

export default function MembershipManagement() {
  const cardList = useAdminCardList();
  const qc = useQueryClient();
  // House rule 7 (founder, 2 Nov 2026): one THB tier list serves every
  // country. #5287 (founder, 6 Nov 2026): it is Thailand's, so a Super Admin
  // whose markets include Thailand adds, edits or deletes a tier, a Thailand
  // team included, as the API's tier writes take it.
  const { apiRole, canMutateThbList } = usePermissions();
  const isSuperadmin = isSuperadminApiRole(apiRole);
  const mayChangeTiers = isSuperadmin && canMutateThbList;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  // Members table filter: by auto-renew (yes/no) or by status (with sub-select).
  const [memberFilter, setMemberFilter] = useState("status");
  const [memberStatus, setMemberStatus] = useState("");
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [search]);
  const [tierModal, setTierModal] = useState<false | "create" | MembershipTier>(
    false,
  );
  const [draft, setDraft] = useState<TierDraft>(emptyTierDraft);
  const [draftErrors, setDraftErrors] = useState<
    Partial<Record<TierDraftField, string>>
  >({});
  // The server's words for a refusal, shown in the pop-up (house rule 8).
  const [serverError, setServerError] = useState<string | null>(null);
  // A new number on every open and every close of the pop-up: an answer that
  // comes back after its pop-up closed never acts on the page (house rule 3).
  const popUpRef = useRef(0);
  // House rule 8: once the pop-up or a card goes, focus moves to the tiers
  // heading, never to <body>; a refusal's words take it in the pop-up.
  const tiersHeading = useRef<HTMLHeadingElement>(null);
  const [headingFocus, setHeadingFocus] = useState(0);
  useEffect(() => {
    if (headingFocus > 0) tiersHeading.current?.focus();
  }, [headingFocus]);
  const serverErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (serverError) serverErrorRef.current?.focus();
  }, [serverError]);

  const statsQ = useQuery({ queryKey: qk.stats, queryFn: getMembershipStats });
  // House rule 2 (#5547): every Edit is built from this read, so each visit
  // reads it again rather than trusting a cache another admin's save made
  // stale.
  const tiersQ = useQuery({
    queryKey: qk.tiers,
    queryFn: getMembershipTiers,
    refetchOnMount: "always",
    staleTime: 0,
  });
  // House rule 3 (#5547): tier writes stay off while one runs (its re-read
  // included) and while the tiers are read, so nothing is built from an old
  // read, and a second Add cannot add a tier twice.
  const writing = useIsMutating({ mutationKey: TIER_WRITE_KEY }) > 0;
  const writesLocked = writing || tiersQ.isFetching;
  // House rule 8 (#5547): a read that fails, the re-read after a tier write
  // included, puts the error view in place of the page, and Try again brings
  // the page back. Focus that fell to <body> either way moves to what shows
  // now: the error view, or the tiers heading. Focus the admin put elsewhere
  // stays.
  const loadFailed = statsQ.isError || tiersQ.isError;
  const errorView = useRef<HTMLDivElement>(null);
  const failedBefore = useRef(false);
  useEffect(() => {
    const cameBack = failedBefore.current && !loadFailed;
    failedBefore.current = loadFailed;
    if (!focusOnBody()) return;
    if (loadFailed) errorView.current?.focus();
    if (cameBack) tiersHeading.current?.focus();
  }, [loadFailed]);
  const plusTierId = (tiersQ.data ?? []).find(
    (t) => t.name === "GoGoPass Plus",
  )?.id;
  const usersQ = useQuery({
    queryKey: qk.users(
      page,
      debouncedSearch,
      plusTierId,
      memberFilter,
      memberStatus,
    ),
    queryFn: () =>
      getMembershipUsers({
        page,
        limit: 10,
        search: debouncedSearch,
        tierId: plusTierId,
        // The API takes one status, or none for every status (#2887).
        status:
          memberFilter === "status" ? memberStatus || undefined : undefined,
        autoRenew:
          memberFilter === "autorenew-yes"
            ? "true"
            : memberFilter === "autorenew-no"
              ? "false"
              : undefined,
      }),
    enabled: Boolean(plusTierId),
  });

  /** The lock as it is at a press, before the page has drawn it. */
  function writesBusy(): boolean {
    return (
      qc.isMutating({ mutationKey: TIER_WRITE_KEY }) > 0 ||
      qc.isFetching({ queryKey: qk.tiers, exact: true }) > 0
    );
  }

  function closeTier({ focusHeading = false } = {}) {
    popUpRef.current += 1;
    setTierModal(false);
    setServerError(null);
    if (focusHeading) setHeadingFocus((count) => count + 1);
  }

  const saveTier = useMutation({
    mutationKey: TIER_WRITE_KEY,
    mutationFn: (write: TierWrite) =>
      write.id === null
        ? createTier(write.body)
        : updateTier(write.id, write.body),
    onSuccess: async (_data, write) => {
      // House rule 2: the tiers are read again before the page says it
      // saved. The write still runs meanwhile, so writes stay off.
      await qc.invalidateQueries({ queryKey: qk.tiers });
      toast.success("Saved");
      if (popUpRef.current === write.popUp) closeTier({ focusHeading: true });
    },
    onError: async (error, write) => {
      const ownPopUp = popUpRef.current === write.popUp;
      if (isRefusal(error)) {
        // Nothing was saved. The server's words (the refusal to turn Off the
        // tier RevenueCat maps, a 403, a body the API refuses) show in the
        // pop-up that sent the save and take focus, or in a toast once it
        // has closed.
        const words = saveRefusalWords(error);
        if (ownPopUp) setServerError(words);
        else toast.error(words);
        return;
      }
      // #5547 (house rule 9): no clear answer may have saved. The pop-up
      // closes, and every tier write stays off until the tiers are read
      // again, so nothing is built from the read before the save.
      if (ownPopUp) closeTier({ focusHeading: true });
      toast.error(SAVE_TIER_UNCONFIRMED);
      await qc.invalidateQueries({ queryKey: qk.tiers });
    },
  });

  // House rule 8 (#5547): a delete moves focus to the tiers heading only from
  // where it left focus, the pressed Delete or <body> once its card went,
  // never from where the admin has moved on to, such as the members search.
  const deletePressed = useRef<Element | null>(null);
  function deleteLeftFocus(): boolean {
    return focusOnBody() || document.activeElement === deletePressed.current;
  }

  const delTier = useMutation({
    mutationKey: TIER_WRITE_KEY,
    mutationFn: deleteMembershipTier,
    onSuccess: async () => {
      // Read again before saying it; the card goes, so focus moves to the
      // tiers heading.
      await qc.invalidateQueries({ queryKey: qk.tiers });
      toast.success("Tier removed");
      if (deleteLeftFocus()) setHeadingFocus((count) => count + 1);
    },
    onError: async (error) => {
      if (isRefusal(error)) {
        // Nothing was removed: the server's words, or what fits its status.
        toast.error(deleteRefusalWords(error));
        return;
      }
      // #5547 (house rule 9): no clear answer may have removed the tier, and
      // its card with it. Focus the delete left moves to the tiers heading,
      // and every tier write stays off until the tiers are read again.
      toast.error(DELETE_TIER_UNCONFIRMED);
      if (deleteLeftFocus()) setHeadingFocus((count) => count + 1);
      await qc.invalidateQueries({ queryKey: qk.tiers });
    },
  });

  function saveDraft() {
    if (!tierModal || writesBusy()) return;
    const create = tierModal === "create";
    const check = checkTierDraft(draft, { create });
    if (!check.ok) {
      setDraftErrors(check.errors);
      return;
    }
    setDraftErrors({});
    // Cleared first, so the same refusal again still takes focus.
    setServerError(null);
    // mutate, not mutateAsync: a refusal goes to onError only, never to an
    // unhandled rejection.
    if (create) {
      saveTier.mutate({ id: null, body: check.body, popUp: popUpRef.current });
      return;
    }
    // House rule 2 (#5547): an edit sends only what changed since the pop-up
    // opened, so it never puts back a field another admin saved since.
    const changes = tierChanges(tierDraftOf(tierModal), check.body);
    if (Object.keys(changes).length === 0) {
      closeTier({ focusHeading: true });
      // A plain toast, not a success one: nothing was saved.
      toast(tierUnchangedWords(tierModal.name));
      return;
    }
    saveTier.mutate({
      id: tierModal.id,
      body: changes,
      popUp: popUpRef.current,
    });
  }

  function openTier(tier: MembershipTier | "create") {
    if (writesBusy()) return;
    popUpRef.current += 1;
    setDraft(tier === "create" ? emptyTierDraft() : tierDraftOf(tier));
    setDraftErrors({});
    setServerError(null);
    setTierModal(tier);
  }

  function askToDelete(tier: MembershipTier) {
    if (writesBusy()) return;
    // mutate, not mutateAsync: a refusal goes to onError only, never to an
    // unhandled rejection.
    if (confirm(`Delete tier “${tier.name}”?`)) {
      // What the delete leaves focused: the pressed Delete, once the
      // question closes.
      deletePressed.current = document.activeElement;
      delTier.mutate(tier.id);
    }
  }

  if (statsQ.isLoading || tiersQ.isLoading) return <AdminTableSkeleton />;

  if (loadFailed) {
    return (
      <div ref={errorView} tabIndex={-1}>
        <AdminQueryError
          title="Could not load membership"
          onRetry={() => {
            void statsQ.refetch();
            void tiersQ.refetch();
          }}
        />
      </div>
    );
  }

  const stats = statsQ.data;
  const tiers = tiersQ.data ?? [];

  return (
    <div className="space-y-8">
      {stats && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              {
                label: "Active members",
                value: stats.totalActiveMembers.toLocaleString(),
              },
              {
                label: "New members",
                value: String(stats.newThisMonth),
                sub: "This month",
              },
              {
                label: "Churn %",
                value:
                  stats.churnRate === null
                    ? "Unavailable"
                    : String(stats.churnRate),
              },
              {
                label: "Revenue MTD (THB)",
                value:
                  stats.revenueMtd === null
                    ? "Unavailable"
                    : stats.revenueMtd.toLocaleString(),
              },
            ] as { label: string; value: string; sub?: string }[]
          ).map((c) => (
            <div
              key={c.label}
              className="flex h-full flex-col rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
            >
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {c.label}
              </p>
              {c.sub && (
                <p className="text-xs text-gray-400 dark:text-gray-500">
                  {c.sub}
                </p>
              )}
              <p className="mt-auto pt-1 text-2xl font-semibold text-gray-900 dark:text-white">
                {c.value}
              </p>
            </div>
          ))}
        </div>
      )}

      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2
            ref={tiersHeading}
            tabIndex={-1}
            className="text-lg font-semibold text-gray-900 dark:text-white"
          >
            Membership tiers
          </h2>
          {mayChangeTiers ? (
            // Off while a tier write or the tiers read runs (#5547). It keeps
            // focus (aria-disabled), and openTier ignores a press.
            <PrimaryButton
              variant="blue"
              aria-disabled={writesLocked || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
              onClick={() => openTier("create")}
            >
              + Add tier
            </PrimaryButton>
          ) : isSuperadmin ? (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              {OUTSIDE_THAILAND_TIERS}
            </p>
          ) : null}
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {tiers.map((t) => (
            <MemberAdminCard
              key={t.id}
              tier={t}
              onEdit={mayChangeTiers ? openTier : undefined}
              onDelete={mayChangeTiers ? askToDelete : undefined}
              locked={writesLocked}
            />
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex shrink-0 items-baseline gap-2">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Membership
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
              Sort by
              <SortByDropdown
                value={memberFilter}
                onChange={(e) => {
                  setMemberFilter(e.target.value);
                  setMemberStatus("");
                  setPage(1);
                }}
              >
                <option value="autorenew-yes">Auto-renew: Yes</option>
                <option value="autorenew-no">Auto-renew: No</option>
                <option value="status">Status</option>
              </SortByDropdown>
            </label>
            {memberFilter === "status" && (
              <SortByDropdown
                value={memberStatus}
                onChange={(e) => {
                  setMemberStatus(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by status"
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="cancelled">Cancelled</option>
                <option value="expired">Expired</option>
              </SortByDropdown>
            )}
            <SearchBar
              placeholder="Search name or email…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        {usersQ.isLoading ? (
          <AdminTableSkeleton rows={5} />
        ) : usersQ.isError ? (
          <p className="mt-4 text-sm text-red-600 dark:text-red-400">
            {
              "Couldn't load members. Please refresh the page, or contact an administrator if it continues."
            }
          </p>
        ) : !usersQ.data?.data.length ? (
          <NoData className="mt-8">No members match.</NoData>
        ) : (
          <>
            {cardList ? (
              <div className="mt-4 flex flex-col gap-3">
                {usersQ.data.data.map((u: UserMembership) => (
                  <AdminListCard
                    key={u.userId}
                    title={u.userName}
                    subtitle={u.email}
                    status={
                      <StatusTag
                        className={
                          u.status === "active"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                            : u.status === "pending"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
                              : u.status === "cancelled"
                                ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
                                : "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300"
                        }
                      >
                        {u.status}
                      </StatusTag>
                    }
                    facts={[
                      { label: "Tier", value: u.tierName },
                      {
                        label: "Dates",
                        value: `${formatDate(u.startDate)} to ${formatDate(u.expiryDate)}`,
                      },
                    ]}
                    actions={
                      <SupportButton
                        href={`/withdraw/${u.userId}?tab=subscription`}
                      >
                        View
                      </SupportButton>
                    }
                  />
                ))}
              </div>
            ) : (
              <div className={`${ADMIN_TABLE_SCROLL_CLASS} mt-4`}>
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-gray-50 dark:bg-white/[0.02]">
                    <tr>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        User
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Tier
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Dates
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Status
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Action
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {usersQ.data.data.map((u: UserMembership) => (
                      <tr
                        key={u.userId}
                        className="text-gray-800 dark:text-gray-200"
                      >
                        <td className="px-3 py-3">
                          <div className="font-medium">{u.userName}</div>
                          <div className="text-xs text-gray-500 dark:text-gray-400">
                            {u.email}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                              u.tierName === "GoGoPass Plus"
                                ? "bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200"
                                : "bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-300"
                            }`}
                          >
                            {u.tierName}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-xs">
                          {formatDate(u.startDate)} to{" "}
                          {formatDate(u.expiryDate)}
                          <div>
                            <span className="text-gray-500 dark:text-gray-400">
                              Auto-renew:
                            </span>{" "}
                            {u.autoRenew ? (
                              <span className="font-medium text-blue-600 dark:text-blue-400">
                                Yes
                              </span>
                            ) : (
                              "No"
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <StatusTag
                            className={
                              u.status === "active"
                                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                                : u.status === "pending"
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
                                  : u.status === "cancelled"
                                    ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
                                    : "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300"
                            }
                          >
                            {u.status}
                          </StatusTag>
                        </td>
                        <td className="px-3 py-3">
                          <SupportButton
                            href={`/withdraw/${u.userId}?tab=subscription`}
                          >
                            View
                          </SupportButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {usersQ.data && (
              <AdminPaginationBar
                page={usersQ.data.page}
                totalPages={usersQ.data.totalPages}
                total={usersQ.data.total}
                limit={usersQ.data.limit}
                onPageChange={(p) => setPage(p)}
              />
            )}
          </>
        )}
      </section>

      <Modal
        isOpen={Boolean(tierModal)}
        onClose={() => closeTier()}
        labelledBy="tier-dialog-title"
        className="max-h-[90vh] max-w-lg overflow-y-auto p-6"
      >
        <h4
          id="tier-dialog-title"
          className="mb-4 text-lg font-semibold text-gray-900 dark:text-white"
        >
          Tier
        </h4>
        <div className="space-y-3">
          {/* #5547: the fields the API keeps are off while a save runs and
              the tiers are read again, so nothing typed then is lost when
              the pop-up closes. Focus is on Save then, which keeps it. */}
          <label
            htmlFor="tier-name"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            Name
          </label>
          <Input
            id="tier-name"
            value={draft.name}
            disabled={writing}
            error={Boolean(draftErrors.name)}
            hint={draftErrors.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          {/* #5547: the API keeps no description, yearly price, monthly cap
              or colour, so they show read only and empty, never as saved. */}
          <label
            htmlFor="tier-description"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            Description
          </label>
          <Input
            id="tier-description"
            value=""
            disabled
            hint={WAITING_ON_SERVER}
          />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="tier-monthly-price"
                className="text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Monthly THB
              </label>
              <Input
                id="tier-monthly-price"
                inputMode="decimal"
                value={draft.monthlyPrice}
                disabled={writing}
                error={Boolean(draftErrors.monthlyPrice)}
                hint={draftErrors.monthlyPrice}
                onChange={(e) =>
                  setDraft({ ...draft, monthlyPrice: e.target.value })
                }
              />
            </div>
            <div>
              <label
                htmlFor="tier-annual-price"
                className="text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Annual THB
              </label>
              <Input
                id="tier-annual-price"
                value=""
                disabled
                hint={WAITING_ON_SERVER}
              />
            </div>
          </div>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {TIER_PRICE_RULE}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="tier-cashback"
                className="text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Cashback %
              </label>
              <Input
                id="tier-cashback"
                inputMode="decimal"
                value={draft.cashbackPercent}
                disabled={writing}
                error={Boolean(draftErrors.cashbackPercent)}
                hint={draftErrors.cashbackPercent}
                onChange={(e) =>
                  setDraft({ ...draft, cashbackPercent: e.target.value })
                }
              />
            </div>
            <div>
              <label
                htmlFor="tier-monthly-cap"
                className="text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Max / month THB
              </label>
              <Input
                id="tier-monthly-cap"
                value=""
                disabled
                hint={WAITING_ON_SERVER}
              />
            </div>
          </div>
          <label
            htmlFor="tier-colour"
            className="text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            Color
          </label>
          <Input id="tier-colour" value="" disabled hint={WAITING_ON_SERVER} />
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={draft.isOn}
              disabled={writing}
              onChange={(e) => setDraft({ ...draft, isOn: e.target.checked })}
            />
            Active
          </label>
          {serverError ? (
            <p
              ref={serverErrorRef}
              role="alert"
              tabIndex={-1}
              className="text-head-sm text-red-600 dark:text-red-300"
            >
              {serverError}
            </p>
          ) : null}
          {/* Off while a tier write runs; it keeps focus (aria-disabled), and
              saveDraft ignores a press, so a double click sends once. */}
          <ControlButton
            aria-disabled={writesLocked || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={saveDraft}
          >
            Save
          </ControlButton>
        </div>
      </Modal>
    </div>
  );
}
