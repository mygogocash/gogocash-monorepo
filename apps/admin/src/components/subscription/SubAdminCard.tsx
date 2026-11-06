"use client";

import type {
  SubscriptionBillingCycle,
  SubscriptionPlan,
} from "@/types/adminModules";
import { formatMoney } from "@/lib/currencyFormat";
import { CYCLE_LABEL } from "@/lib/subscriptionCycle";
import { STATUS_BADGE_BASE } from "@/lib/statusBadge";
import SecondaryButton from "@/components/ui/button/SecondaryButton";

/** Colored top-border accent per billing cycle (mirrors Membership tier colors). */
const PLAN_ACCENT: Record<SubscriptionBillingCycle, string> = {
  monthly: "#3b82f6", // blue-500
  quarterly: "#f59e0b", // amber-500
  annual: "#8b5cf6", // violet-500
};

/** Active or Inactive, from the plan's `is_active` (#5286). */
const PLAN_STATUS: Record<
  SubscriptionPlan["status"],
  { label: string; badge: string }
> = {
  active: {
    label: "Active",
    badge:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  },
  inactive: {
    label: "Inactive",
    badge: "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300",
  },
};

/** Per-cycle unit word for the price line ("149 THB / month"). */
const CYCLE_UNIT: Record<SubscriptionBillingCycle, string> = {
  monthly: "month",
  quarterly: "quarter",
  annual: "year",
};

/** Subscription plan card (admin) shown on the Subscription management page. */
export default function SubAdminCard({
  plan,
  onEdit,
  onDelete,
}: {
  plan: SubscriptionPlan;
  /** Left out for an admin who may not change plans (#5287): no buttons. */
  onEdit?: (plan: SubscriptionPlan) => void;
  onDelete?: (plan: SubscriptionPlan) => void;
}) {
  return (
    <div
      className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
      style={{
        borderTopColor: plan.billingCycle
          ? PLAN_ACCENT[plan.billingCycle]
          : "#9ca3af", // gray-400: a cycle the admin does not know
        borderTopWidth: 4,
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900 dark:text-white">
            {plan.name}
          </h3>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {plan.billingCycle ? CYCLE_LABEL[plan.billingCycle] : "—"}
          </p>
        </div>
        <span
          className={`${STATUS_BADGE_BASE} ${PLAN_STATUS[plan.status].badge}`}
        >
          {PLAN_STATUS[plan.status].label}
        </span>
      </div>
      <dl className="mt-3 space-y-1.5 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-gray-500 dark:text-gray-400">Price</dt>
          <dd className="font-medium text-gray-800 dark:text-gray-200">
            {formatMoney(plan.price, plan.currency, { fallback: "—" })}
            {plan.billingCycle ? ` / ${CYCLE_UNIT[plan.billingCycle]}` : ""}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-gray-500 dark:text-gray-400">Trial</dt>
          <dd className="font-medium text-gray-800 dark:text-gray-200">
            {plan.trialDays} days
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-gray-500 dark:text-gray-400">Subscribers</dt>
          <dd className="font-medium text-gray-800 dark:text-gray-200">
            {plan.subscriberCount === null
              ? "—"
              : plan.subscriberCount.toLocaleString()}
          </dd>
        </div>
      </dl>
      {onEdit || onDelete ? (
        <div className="mt-4 flex gap-2">
          {onEdit ? (
            <SecondaryButton onClick={() => onEdit(plan)}>Edit</SecondaryButton>
          ) : null}
          {onDelete ? (
            <SecondaryButton onClick={() => onDelete(plan)}>
              Delete
            </SecondaryButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
