"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { usePermissions } from "@/hooks/usePermissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
  checkTierDraft,
  emptyTierDraft,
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
import { useEffect, useState } from "react";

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
 * #5547 (house rule 9): a tier save with no clear answer (a 5xx, an edge page,
 * a timeout, no answer) may have saved. The redesign page's words.
 */
const SAVE_TIER_UNCONFIRMED =
  "We could not confirm the save, so it may have been saved. The list is read again: check the tier before you save it again.";
/** A field the API does not keep yet (#5547), in the redesign page's words. */
const WAITING_ON_SERVER = "Waiting on the server";
const COUNTRY_TEAM_TIERS =
  "Country teams cannot change tiers: one tier list serves every country.";

/** The admin client rejects with the response, so `status` is on the error. */
function isRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}

/**
 * #4367: a delete refused below 500 says why in the server's words (members
 * on the tier, or the tier RevenueCat maps). A 5xx gives no reason the admin
 * can act on (the API's filter sends "Internal server error"), and a network
 * failure has no server words, so both keep the general words and their next
 * step.
 */
function refusalWords(error: unknown, fallback: string): string {
  return isRefusal(error) ? getApiErrorMessage(error, fallback) : fallback;
}

/**
 * #5547: the pop-up edits the redesign page's draft, so a save goes through
 * its mapping to the API's own fields (`checkTierDraft`); the API refuses any
 * other key. The benefits ride along as they are: the pop-up does not show
 * them, and a draft without them would save an empty list.
 */
function tierDraftOf(tier: MembershipTier): TierDraft {
  return {
    name: tier.name,
    isOn: tier.isActive,
    gives: tier.benefits.map((benefit) => benefit.label).join("\n"),
    monthlyPrice: String(tier.monthlyPrice),
    cashbackPercent: String(tier.cashbackRate),
  };
}

export default function MembershipManagement() {
  const cardList = useAdminCardList();
  const qc = useQueryClient();
  // House rule 7 (founder, 2 Nov 2026): one THB tier list serves every
  // country, so only a Super Admin who may change worldwide records adds,
  // edits or deletes a tier. The API checks the role only.
  const { apiRole, canMutateGlobal } = usePermissions();
  const isSuperadmin = isSuperadminApiRole(apiRole);
  const mayChangeTiers = isSuperadmin && canMutateGlobal;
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

  const statsQ = useQuery({ queryKey: qk.stats, queryFn: getMembershipStats });
  const tiersQ = useQuery({ queryKey: qk.tiers, queryFn: getMembershipTiers });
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

  const saveTier = useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: TierWriteBody }) =>
      id === null ? createTier(body) : updateTier(id, body),
    onSuccess: () => {
      toast.success("Saved");
      void qc.invalidateQueries({ queryKey: qk.tiers });
      setTierModal(false);
    },
    onError: (error) => {
      if (isRefusal(error)) {
        // The server's words: the refusal to turn Off the tier RevenueCat
        // maps (#5535), a 403, a body the API refuses. Nothing was saved, so
        // the pop-up stays open.
        toast.error(getApiErrorMessage(error, SAVE_TIER_FAILED));
        return;
      }
      // #5547 (house rule 9): no clear answer may have saved. The pop-up
      // closes and the tiers are read again; Add a tier stays off until that
      // read lands, so a second Add cannot add the tier twice.
      setTierModal(false);
      toast.error(SAVE_TIER_UNCONFIRMED);
      void qc.invalidateQueries({ queryKey: qk.tiers });
    },
  });

  const delTier = useMutation({
    mutationFn: deleteMembershipTier,
    onSuccess: () => {
      toast.success("Tier removed");
      void qc.invalidateQueries({ queryKey: qk.tiers });
    },
    onError: (error) => toast.error(refusalWords(error, DELETE_TIER_FAILED)),
  });

  function saveDraft() {
    if (!tierModal) return;
    const check = checkTierDraft(draft, { create: tierModal === "create" });
    if (!check.ok) {
      setDraftErrors(check.errors);
      return;
    }
    setDraftErrors({});
    // mutate, not mutateAsync: a refusal goes to onError only, never to an
    // unhandled rejection.
    saveTier.mutate({
      id: tierModal === "create" ? null : tierModal.id,
      body: check.body,
    });
  }

  function openTier(tier: MembershipTier | "create") {
    setDraft(tier === "create" ? emptyTierDraft() : tierDraftOf(tier));
    setDraftErrors({});
    setTierModal(tier);
  }

  function askToDelete(tier: MembershipTier) {
    // mutate, not mutateAsync: a refusal goes to onError only, never to an
    // unhandled rejection.
    if (confirm(`Delete tier “${tier.name}”?`)) delTier.mutate(tier.id);
  }

  if (statsQ.isLoading || tiersQ.isLoading) return <AdminTableSkeleton />;

  if (statsQ.isError || tiersQ.isError) {
    return (
      <AdminQueryError
        title="Could not load membership"
        onRetry={() => {
          void statsQ.refetch();
          void tiersQ.refetch();
        }}
      />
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
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Membership tiers
          </h2>
          {mayChangeTiers ? (
            // Off while the tiers are read, so after a save that may have
            // landed, Add waits for the list (#5547).
            <PrimaryButton
              variant="blue"
              disabled={tiersQ.isFetching}
              onClick={() => openTier("create")}
            >
              + Add tier
            </PrimaryButton>
          ) : isSuperadmin ? (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              {COUNTRY_TEAM_TIERS}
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
        onClose={() => setTierModal(false)}
        className="max-h-[90vh] max-w-lg overflow-y-auto p-6"
      >
        <h4 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">
          Tier
        </h4>
        <div className="space-y-3">
          <label
            htmlFor="tier-name"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            Name
          </label>
          <Input
            id="tier-name"
            value={draft.name}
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
                type="number"
                value={draft.monthlyPrice}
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
                type="number"
                value={draft.cashbackPercent}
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
              onChange={(e) => setDraft({ ...draft, isOn: e.target.checked })}
            />
            Active
          </label>
          <ControlButton onClick={saveDraft} disabled={saveTier.isPending}>
            Save
          </ControlButton>
        </div>
      </Modal>
    </div>
  );
}
