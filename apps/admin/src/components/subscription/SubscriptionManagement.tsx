"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteSubscriptionPlan,
  getSubscriptionPlans,
  getSubscriptions,
  getSubscriptionStats,
  postSubscriptionPlan,
  putSubscriptionPlan,
} from "@/lib/api/adminModulesApi";
import {
  SUBSCRIPTION_STATUSES,
  type Subscription,
  type SubscriptionBillingCycle,
  type SubscriptionPlan,
  type SubscriptionPlanInput,
  type SubscriptionStatus,
} from "@/types/adminModules";
import { formatDate } from "@/lib/dateFormat";
import { CYCLE_LABEL, CYCLE_BADGE } from "@/lib/subscriptionCycle";
import { STATUS_BADGE_BASE } from "@/lib/statusBadge";
import { isDirty } from "@/lib/isDirty";
import { ControlButton } from "@/components/ui/control/Control";
import PrimaryButton from "@/components/ui/button/PrimaryButton";
import { Modal } from "@/components/ui/modal";
import Input from "@/components/form/input/InputField";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import SubAdminCard from "@/components/subscription/SubAdminCard";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import SearchBar from "@/components/ui/button/SearchBar";
import SupportButton from "@/components/ui/button/SupportButton";
import toast from "react-hot-toast";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { useEffect, useState } from "react";
import { usePermissions } from "@/hooks/usePermissions";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

const OUTSIDE_THAILAND_PLANS =
  "Only admins whose markets include Thailand can change plans: one THB plan list serves every country.";
import { cutMoney2 } from "@gogocash/contracts";

/** Colored pill per stored subscription status (#5286). */
const SUB_STATUS: Record<SubscriptionStatus, { label: string; badge: string }> =
  {
    active: {
      label: "Active",
      badge:
        "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
    },
    paused: {
      label: "Paused",
      badge:
        "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
    },
    cancelled: {
      label: "Cancelled",
      badge: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
    },
    expired: {
      label: "Expired",
      badge:
        "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300",
    },
  };

/** A status the admin does not know (none is stored today) reads "—". */
const UNKNOWN_STATUS = {
  label: "—",
  badge: "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300",
};

function statusOf(s: Subscription) {
  return s.status ? SUB_STATUS[s.status] : UNKNOWN_STATUS;
}

/** D3: the username, else the user ID. Never the email. */
function memberName(s: Subscription): string {
  return s.userName || s.userId || "—";
}

/** The user ID under the name; nothing when the ID already is the name. */
function memberSub(s: Subscription): string | undefined {
  return s.userName && s.userId ? s.userId : undefined;
}

/** "Plus · Annually": the plan's name and its cycle, from the row. */
function planWords(s: Subscription): string {
  const name = s.planName || "—";
  return s.billingCycle ? `${name} · ${CYCLE_LABEL[s.billingCycle]}` : name;
}

/** When a paused or cancelled subscription stopped, from the row. */
function stoppedLine(s: Subscription): string | null {
  if (s.status === "paused" && s.pausedAt) {
    return `Paused ${formatDate(s.pausedAt)}`;
  }
  if (s.status === "cancelled" && s.cancelledAt) {
    return `Cancelled ${formatDate(s.cancelledAt)}`;
  }
  return null;
}

type PlanDraft = {
  name: string;
  description: string;
  /** Null while the cycle is unknown: Save stays off until one is chosen. */
  billingCycle: SubscriptionBillingCycle | null;
  /** Null while the price is unknown or blank: Save stays off until one is typed. */
  price: number | null;
  trialDays: number;
  status: SubscriptionPlan["status"];
};

const NEW_PLAN: PlanDraft = {
  name: "",
  description: "",
  billingCycle: "monthly",
  price: 149,
  trialDays: 7,
  // Not offered until an admin sets it Active.
  status: "inactive",
};

/** A plan as read, as the editor holds it. */
function draftOf(plan: SubscriptionPlan): PlanDraft {
  return {
    name: plan.name,
    description: plan.description,
    // A cycle or price the server did not send stays blank, never a guess
    // such as monthly or 0 (#5286).
    billingCycle: plan.billingCycle,
    price: plan.price,
    trialDays: plan.trialDays,
    status: plan.status,
  };
}

export default function SubscriptionManagement() {
  const cardList = useAdminCardList();
  const qc = useQueryClient();
  // #5287: the plans are one THB list for every market, so only a Super
  // Admin whose markets include Thailand changes them, as the API's
  // `assertCanMutateThbList` takes it and the classic Membership page gates
  // its tiers.
  const { apiRole, canMutateThbList } = usePermissions();
  const isSuperadmin = isSuperadminApiRole(apiRole);
  const mayChangePlans = isSuperadmin && canMutateThbList;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  // Subscriptions table filter: by status or by plan (sub-select). The API
  // takes `status` and `planId` only (#5286).
  const [subFilter, setSubFilter] = useState("status");
  const [subStatus, setSubStatus] = useState<SubscriptionStatus | "">("");
  const [subPlan, setSubPlan] = useState("");
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [search]);
  const [planModal, setPlanModal] = useState<
    false | "create" | SubscriptionPlan
  >(false);
  const [draft, setDraft] = useState<PlanDraft>(NEW_PLAN);
  // Baseline snapshot of the draft when the modal opens; drives "disable Save
  // until the form has unsaved changes". Captured alongside every setDraft that
  // opens the modal (create defaults / loaded plan) so it reflects the real
  // starting values.
  const [initialDraft, setInitialDraft] = useState<PlanDraft>(NEW_PLAN);

  const statsQ = useQuery({
    queryKey: ["admin", "subscription", "stats"],
    queryFn: getSubscriptionStats,
  });
  const plansQ = useQuery({
    queryKey: ["admin", "subscription", "plans"],
    queryFn: getSubscriptionPlans,
  });
  const subsQ = useQuery({
    queryKey: [
      "admin",
      "subscription",
      "subs",
      page,
      debouncedSearch,
      subFilter,
      subStatus,
      subPlan,
    ],
    queryFn: () =>
      getSubscriptions({
        page,
        limit: 10,
        search: debouncedSearch,
        status: subFilter === "status" ? subStatus || undefined : undefined,
        planId: subFilter === "plan" ? subPlan || undefined : undefined,
      }),
  });

  const savePlan = useMutation({
    mutationFn: async () => {
      if (draft.price === null) throw new Error("Type the plan's price.");
      if (draft.billingCycle === null) {
        throw new Error("Choose the plan's billing cycle.");
      }
      // Only the fields the API's plan DTO accepts (#5286); the server names
      // a new plan and counts its subscribers.
      const body: SubscriptionPlanInput = {
        name: draft.name.trim() || "Untitled",
        description: draft.description.trim(),
        billingCycle: draft.billingCycle,
        price: Number(draft.price),
        trialDays: Number(draft.trialDays),
        status: draft.status,
      };
      if (planModal === "create") {
        await postSubscriptionPlan(body);
      } else if (typeof planModal === "object") {
        await putSubscriptionPlan(planModal.id, body);
      }
    },
    onSuccess: () => {
      toast.success("Plan saved");
      void qc.invalidateQueries({
        queryKey: ["admin", "subscription", "plans"],
      });
      setPlanModal(false);
    },
    // The server's words first, such as its refusal of a save from an admin
    // whose markets leave out Thailand (the plans are one THB list, #5287).
    onError: (error) =>
      toast.error(
        getApiErrorMessage(
          error,
          "Couldn't save the plan. Please try again, or contact an administrator if it continues.",
        ),
      ),
  });

  const delPlan = useMutation({
    mutationFn: deleteSubscriptionPlan,
    onSuccess: () => {
      toast.success("Deleted");
      void qc.invalidateQueries({
        queryKey: ["admin", "subscription", "plans"],
      });
    },
    // #5633: a refused delete said nothing; it shows the server's words.
    onError: (error) =>
      toast.error(
        getApiErrorMessage(
          error,
          "Couldn't delete the plan. Please try again, or contact an administrator if it continues.",
        ),
      ),
  });

  if (statsQ.isLoading || plansQ.isLoading) return <AdminTableSkeleton />;

  if (statsQ.isError || plansQ.isError) {
    return (
      <AdminQueryError
        title="Could not load subscriptions"
        onRetry={() => {
          void statsQ.refetch();
          void plansQ.refetch();
        }}
      />
    );
  }

  const plans = plansQ.data ?? [];

  return (
    <div className="space-y-8">
      {statsQ.data && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              label: "Total subscriptions",
              value: statsQ.data.totalSubscriptions.toLocaleString(),
            },
            {
              label: "Active subscriptions",
              value: statsQ.data.activeSubscriptions.toLocaleString(),
            },
            {
              label: "Cancelled subscriptions",
              value: statsQ.data.cancelledSubscriptions.toLocaleString(),
            },
            {
              // The server adds the plan price of each active subscription,
              // in any currency and billing cycle, so the sum is never
              // labelled THB (#5514). Cut to 2 decimals, never rounded (#3106).
              label:
                "Plan price of each active subscription, added up (any currency, any cycle)",
              value: cutMoney2(statsQ.data.activePlanValue).toLocaleString(
                "en-US",
                { minimumFractionDigits: 2, maximumFractionDigits: 2 },
              ),
            },
          ].map((c) => (
            <div
              key={c.label}
              className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
            >
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {c.label}
              </p>
              <p className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
                {c.value}
              </p>
            </div>
          ))}
        </div>
      )}

      <section>
        <div className="mb-4 flex justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Plans
          </h2>
          {mayChangePlans ? (
            <PrimaryButton
              variant="blue"
              onClick={() => {
                setDraft(NEW_PLAN);
                setInitialDraft(NEW_PLAN);
                setPlanModal("create");
              }}
            >
              + Create plan
            </PrimaryButton>
          ) : isSuperadmin ? (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              {OUTSIDE_THAILAND_PLANS}
            </p>
          ) : null}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {plans.map((p) => (
            <SubAdminCard
              key={p.id}
              plan={p}
              onEdit={
                mayChangePlans
                  ? (plan) => {
                      setDraft(draftOf(plan));
                      setInitialDraft(draftOf(plan));
                      setPlanModal(plan);
                    }
                  : undefined
              }
              onDelete={
                mayChangePlans
                  ? (plan) => {
                      // mutate, not mutateAsync: a refusal goes to onError
                      // only, never to an unhandled rejection.
                      if (confirm("Delete plan?")) delPlan.mutate(plan.id);
                    }
                  : undefined
              }
            />
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex shrink-0 items-baseline gap-2">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Subscriptions
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
              Sort by
              <SortByDropdown
                value={subFilter}
                onChange={(e) => {
                  setSubFilter(e.target.value);
                  setSubStatus("");
                  setSubPlan("");
                  setPage(1);
                }}
              >
                <option value="status">Status</option>
                <option value="plan">Plan</option>
              </SortByDropdown>
            </label>
            {subFilter === "status" && (
              <SortByDropdown
                value={subStatus}
                onChange={(e) => {
                  setSubStatus(e.target.value as SubscriptionStatus | "");
                  setPage(1);
                }}
                aria-label="Filter by status"
              >
                <option value="">All statuses</option>
                {SUBSCRIPTION_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {SUB_STATUS[status].label}
                  </option>
                ))}
              </SortByDropdown>
            )}
            {subFilter === "plan" && (
              <SortByDropdown
                value={subPlan}
                onChange={(e) => {
                  setSubPlan(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by plan"
              >
                <option value="">All plans</option>
                {plans
                  .filter((p) => p.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || p.id}
                    </option>
                  ))}
              </SortByDropdown>
            )}
            <SearchBar
              placeholder="Search name or email…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        {subsQ.isLoading ? (
          <AdminTableSkeleton rows={5} />
        ) : subsQ.isError ? (
          <p className="mt-4 text-sm text-red-600">
            {
              "Couldn't load subscriptions. Please refresh the page, or contact an administrator if it continues."
            }
          </p>
        ) : !subsQ.data?.data.length ? (
          <p className="mt-6 text-center text-sm text-gray-500">
            No subscriptions.
          </p>
        ) : (
          <>
            {cardList ? (
              <div className="mt-4 flex flex-col gap-3">
                {subsQ.data.data.map((s: Subscription) => (
                  <AdminListCard
                    key={s.id}
                    title={memberName(s)}
                    subtitle={memberSub(s)}
                    status={
                      <span
                        className={`${STATUS_BADGE_BASE} ${statusOf(s).badge}`}
                      >
                        {statusOf(s).label}
                      </span>
                    }
                    facts={[
                      { label: "Plan", value: planWords(s) },
                      {
                        label: "Dates",
                        value: `${formatDate(s.startDate)} to ${formatDate(s.nextBillingDate)}`,
                      },
                      ...(stoppedLine(s)
                        ? [
                            {
                              label: "Stopped",
                              value: stoppedLine(s) as string,
                            },
                          ]
                        : []),
                    ]}
                    actions={
                      <SupportButton
                        href={`/withdraw/${s.userId}?tab=subscription`}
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
                        Plan
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Dates
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Status
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {subsQ.data.data.map((s: Subscription) => (
                      <tr
                        key={s.id}
                        className="text-gray-800 dark:text-gray-200"
                      >
                        <td className="px-3 py-3">
                          <div className="font-medium">{memberName(s)}</div>
                          {memberSub(s) ? (
                            <div className="font-mono text-xs text-gray-500 dark:text-gray-400">
                              {memberSub(s)}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-medium">{s.planName || "—"}</div>
                          {s.billingCycle ? (
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${CYCLE_BADGE[s.billingCycle]}`}
                            >
                              {CYCLE_LABEL[s.billingCycle]}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 text-xs">
                          {formatDate(s.startDate)} to{" "}
                          {formatDate(s.nextBillingDate)}
                          {stoppedLine(s) ? (
                            <div className="text-gray-500 dark:text-gray-400">
                              {stoppedLine(s)}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`${STATUS_BADGE_BASE} ${statusOf(s).badge}`}
                          >
                            {statusOf(s).label}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <SupportButton
                            href={`/withdraw/${s.userId}?tab=subscription`}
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
            {subsQ.data && (
              <AdminPaginationBar
                page={subsQ.data.page}
                totalPages={subsQ.data.totalPages}
                total={subsQ.data.total}
                limit={subsQ.data.limit}
                onPageChange={setPage}
              />
            )}
          </>
        )}
      </section>

      <Modal
        isOpen={Boolean(planModal)}
        onClose={() => setPlanModal(false)}
        className="max-w-lg p-6"
      >
        <h4 className="mb-4 font-semibold text-gray-900 dark:text-white">
          Plan
        </h4>
        <div className="space-y-3">
          <Input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="Name"
          />
          {/* The API needs a description on every plan (#5286). */}
          <Input
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
            placeholder="Description"
          />
          <select
            aria-label="Billing cycle"
            className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            value={draft.billingCycle ?? ""}
            onChange={(e) =>
              setDraft({
                ...draft,
                billingCycle: e.target.value as SubscriptionBillingCycle,
              })
            }
          >
            {draft.billingCycle === null ? (
              <option value="" disabled>
                Choose a billing cycle
              </option>
            ) : null}
            <option value="monthly">{CYCLE_LABEL.monthly}</option>
            <option value="quarterly">{CYCLE_LABEL.quarterly}</option>
            <option value="annual">{CYCLE_LABEL.annual}</option>
          </select>
          <Input
            type="number"
            ariaLabel="Price"
            value={draft.price === null ? "" : String(draft.price)}
            onChange={(e) =>
              setDraft({
                ...draft,
                price:
                  e.target.value.trim() === "" ||
                  !Number.isFinite(Number(e.target.value))
                    ? null
                    : Number(e.target.value),
              })
            }
            placeholder="Price"
          />
          <Input
            type="number"
            value={String(draft.trialDays)}
            onChange={(e) =>
              setDraft({ ...draft, trialDays: Number(e.target.value) })
            }
            placeholder="Trial days"
          />
          <select
            aria-label="Plan status"
            className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            value={draft.status}
            onChange={(e) =>
              setDraft({
                ...draft,
                status: e.target.value as SubscriptionPlan["status"],
              })
            }
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <ControlButton
            disabled={
              savePlan.isPending ||
              draft.price === null ||
              draft.billingCycle === null ||
              !draft.description.trim() ||
              !isDirty(draft, initialDraft)
            }
            onClick={() => savePlan.mutate()}
          >
            Save
          </ControlButton>
        </div>
      </Modal>
    </div>
  );
}
