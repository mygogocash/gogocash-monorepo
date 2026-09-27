"use client";
import DatePicker from "@/components/form/date-picker";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import Link from "next/link";
import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import NoData from "@/components/common/NoData";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { SUPPORT_BUTTON_CLASS } from "@/components/ui/button/SupportButton";
import { usePermissions } from "@/hooks/usePermissions";
import { formatDate } from "@/lib/dateFormat";
import { STATUS_BADGE_BASE } from "@/lib/statusBadge";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import { ControlButton, ControlSelect } from "@/components/ui/control/Control";
import {
  WITHDRAW_FEE_COUPON_SOURCE_VIEW_OPTIONS,
  bulkDisableWithdrawFeeCoupons,
  dailyRewardsCouponRedemption,
  distinctBulkDisableFailureReasons,
  formatBangkokDate,
  isSystemIssuedWithdrawFeeCoupon,
  mayToggleSystemIssuedWithdrawFeeCoupons,
  memberSearchHref,
  parseWithdrawFeeCouponSourceView,
  selectableForBulkDisable,
  withdrawFeeCouponListParams,
  withdrawFeeCouponPageSize,
  type BulkDisableResult,
  type DailyRewardsCouponRedemption,
  type WithdrawFeeCouponSourceView,
} from "@/lib/withdrawFeeCouponSourceFilter";

type DiscountMode = "fixed" | "percent" | "waive";

export type WithdrawFeeCoupon = {
  _id: string;
  code: string;
  name: string;
  discount_mode: DiscountMode;
  discount_value: number;
  currency: string;
  start_at: string;
  end_at: string;
  disabled: boolean;
  quantity?: number;
  quantity_used: number;
  unlimited_quantity: boolean;
  usage_per_user: number;
  /** Daily Rewards: the only member who may redeem this coupon. */
  assigned_user_id?: string | null;
  /** `daily_checkin` for system-issued coupons; absent when team-authored. */
  source?: string | null;
};

export type WithdrawFeeCouponStatus =
  "Scheduled" | "Expired" | "Exhausted" | "Disabled" | "Active";

export function getWithdrawFeeCouponStatus(
  row: WithdrawFeeCoupon,
  now = new Date(),
): WithdrawFeeCouponStatus {
  if (row.disabled) return "Disabled";
  if (now.getTime() < new Date(row.start_at).getTime()) return "Scheduled";
  if (now.getTime() > new Date(row.end_at).getTime()) return "Expired";
  if (
    !row.unlimited_quantity &&
    row.quantity !== undefined &&
    row.quantity_used >= row.quantity
  ) {
    return "Exhausted";
  }
  return "Active";
}

const STATUS_CLASSES: Record<WithdrawFeeCouponStatus, string> = {
  Active:
    "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400",
  Disabled: "bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-300",
  Exhausted:
    "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400",
  Expired:
    "bg-error-50 text-error-700 dark:bg-error-500/15 dark:text-error-400",
  Scheduled:
    "bg-blue-light-50 text-blue-light-700 dark:bg-blue-light-500/15 dark:text-blue-light-400",
};

/**
 * Redemption badges reuse the lifecycle palette: a redeemed single-use coupon
 * is the system-issued twin of "Exhausted".
 */
const REDEMPTION_CLASSES: Record<DailyRewardsCouponRedemption, string> = {
  Unused: STATUS_CLASSES.Active,
  Redeemed: STATUS_CLASSES.Exhausted,
  Expired: STATUS_CLASSES.Expired,
  Disabled: STATUS_CLASSES.Disabled,
};

function couponCount(n: number): string {
  return `${n} ${n === 1 ? "coupon" : "coupons"}`;
}

type SystemIssuedCouponTableProps = {
  rows: WithdrawFeeCoupon[];
  /** Superadmin with coupon:manage; everyone else sees the rows read-only. */
  canToggle: boolean;
  selectableIds: ReadonlySet<string>;
  selectedIds: readonly string[];
  onToggleSelected: (id: string) => void;
  onToggleAll: () => void;
  onToggleDisabled: (row: WithdrawFeeCoupon) => void;
  toggleBusy: boolean;
};

/**
 * The "System-issued (Daily Rewards)" view. Each coupon's terms are fixed at
 * issue (one waiver, one member, D6 expiry), so the only control is enable or
 * disable; the API refuses any other edit, and only a superadmin may make
 * that one.
 */
function SystemIssuedCouponTable({
  rows,
  canToggle,
  selectableIds,
  selectedIds,
  onToggleSelected,
  onToggleAll,
  onToggleDisabled,
  toggleBusy,
}: SystemIssuedCouponTableProps) {
  const selected = new Set(selectedIds);
  const allSelected =
    selectableIds.size > 0 && selectedIds.length === selectableIds.size;
  const someSelected = selectedIds.length > 0 && !allSelected;
  return (
    <div
      className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-gray-200 dark:border-gray-800`}
    >
      <table className="text-head-sm min-w-full text-left">
        <thead className="bg-gray-50 text-gray-600 dark:bg-white/[0.03] dark:text-gray-400">
          <tr>
            {canToggle ? (
              <th className="px-3 py-2 font-medium">
                <input
                  type="checkbox"
                  aria-label="Select all enabled coupons on this page"
                  checked={allSelected}
                  disabled={selectableIds.size === 0}
                  ref={(node) => {
                    if (node) node.indeterminate = someSelected;
                  }}
                  onChange={onToggleAll}
                />
              </th>
            ) : null}
            <th className="px-3 py-2 font-medium">Code</th>
            <th className="px-3 py-2 font-medium">Member</th>
            <th className="px-3 py-2 font-medium">Issued (Bangkok)</th>
            <th className="px-3 py-2 font-medium">Expires (Bangkok)</th>
            <th className="px-3 py-2 font-medium">Redemption</th>
            {canToggle ? (
              <th className="px-3 py-2 font-medium">Actions</th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const memberHref = memberSearchHref(row.assigned_user_id);
            const redemption = dailyRewardsCouponRedemption(row);
            return (
              <tr
                key={row._id}
                className="border-t border-gray-100 dark:border-gray-800"
              >
                {canToggle ? (
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Select coupon ${row.code}`}
                      checked={selected.has(row._id)}
                      disabled={!selectableIds.has(row._id)}
                      onChange={() => onToggleSelected(row._id)}
                    />
                  </td>
                ) : null}
                <td className="px-3 py-2 font-mono text-gray-800 dark:text-white/90">
                  {row.code}
                </td>
                <td className="px-3 py-2 text-gray-800 dark:text-gray-300">
                  {memberHref ? (
                    <Link
                      className="text-brand-500 font-mono underline"
                      href={memberHref}
                    >
                      {row.assigned_user_id}
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-3 py-2 text-gray-800 dark:text-gray-300">
                  {formatBangkokDate(row.start_at)}
                </td>
                <td className="px-3 py-2 text-gray-800 dark:text-gray-300">
                  {formatBangkokDate(row.end_at)}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`${STATUS_BADGE_BASE} ${REDEMPTION_CLASSES[redemption]}`}
                  >
                    {redemption}
                  </span>
                </td>
                {canToggle ? (
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      className="text-brand-500 text-head-sm underline"
                      disabled={toggleBusy}
                      onClick={() => onToggleDisabled(row)}
                    >
                      {row.disabled ? "Enable" : "Disable"}
                    </button>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type ListResponse = {
  data: WithdrawFeeCoupon[];
  total: number;
  page: number;
  limit: number;
};

type FormState = {
  code: string;
  name: string;
  discount_mode: DiscountMode;
  discount_value: string;
  start_at: string;
  end_at: string;
  unlimited_quantity: boolean;
  quantity: string;
  usage_per_user: string;
  disabled: boolean;
};

function isoDatePlusDays(days: number): string {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

const EMPTY_FORM: FormState = {
  code: "",
  name: "",
  discount_mode: "fixed",
  discount_value: "10",
  start_at: new Date().toISOString().slice(0, 10),
  end_at: isoDatePlusDays(30),
  unlimited_quantity: true,
  quantity: "100",
  usage_per_user: "1",
  disabled: false,
};

function twelveFreeWithdrawalsForm(code: string): FormState {
  return {
    ...EMPTY_FORM,
    code,
    name: "12 free withdrawals",
    discount_mode: "waive",
    discount_value: "0",
    end_at: isoDatePlusDays(365),
    usage_per_user: "12",
    unlimited_quantity: true,
  };
}

function rowToForm(row: WithdrawFeeCoupon): FormState {
  return {
    code: row.code,
    name: row.name,
    discount_mode: row.discount_mode,
    discount_value: String(row.discount_value),
    start_at: row.start_at.slice(0, 10),
    end_at: row.end_at.slice(0, 10),
    unlimited_quantity: row.unlimited_quantity,
    quantity: String(row.quantity ?? 100),
    usage_per_user: String(row.usage_per_user),
    disabled: row.disabled,
  };
}

function randomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "GGC";
  for (let i = 0; i < 6; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function formatDiscount(row: WithdrawFeeCoupon): string {
  if (row.discount_mode === "waive") return "Full fee waiver";
  if (row.discount_mode === "percent") return `${row.discount_value}% off fee`;
  return `${row.discount_value.toFixed(2)} ${row.currency} off fee`;
}

export default function WithdrawFeeCouponTable() {
  const permissions = usePermissions();
  const canManage = permissions.ready && permissions.can("coupon:manage");
  const canToggleSystemIssued =
    canManage && mayToggleSystemIssuedWithdrawFeeCoupons(permissions.apiRole);
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [codeMode, setCodeMode] = useState<"generate" | "custom">("generate");
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sourceView, setSourceView] =
    useState<WithdrawFeeCouponSourceView>("admin");
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkDisableResult | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const systemView = sourceView === "daily_checkin";
  const limit = withdrawFeeCouponPageSize(sourceView);

  useEffect(() => {
    const timeout = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timeout);
  }, [search]);

  const { data, isLoading, isError, error } = useQuery<ListResponse>({
    queryKey: [
      "withdraw-fee-coupons",
      sourceView,
      page,
      limit,
      debouncedSearch,
    ],
    queryFn: ({ signal }) =>
      client
        .get("/admin/withdraw-fee-coupons", {
          params: withdrawFeeCouponListParams({
            limit,
            page,
            search: debouncedSearch,
            source: sourceView,
          }),
          signal,
        })
        .then((res) => res.data),
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: form.name.trim(),
        discount_mode: form.discount_mode,
        discount_value:
          form.discount_mode === "waive" ? 0 : Number(form.discount_value),
        currency: "THB",
        start_at: new Date(`${form.start_at}T00:00:00.000Z`).toISOString(),
        end_at: new Date(`${form.end_at}T23:59:59.000Z`).toISOString(),
        unlimited_quantity: form.unlimited_quantity,
        quantity: form.unlimited_quantity ? undefined : Number(form.quantity),
        usage_per_user: Number(form.usage_per_user) || 1,
        disabled: form.disabled,
        applies_to: ["bank_transfer"],
      };
      if (editingId) {
        return client
          .patch(`/admin/withdraw-fee-coupons/${editingId}`, payload)
          .then((r) => r.data);
      }
      return client
        .post("/admin/withdraw-fee-coupons", {
          ...payload,
          code: form.code.trim(),
        })
        .then((r) => r.data);
    },
    onSuccess: async () => {
      setFormOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      setFormError(null);
      await queryClient.invalidateQueries({
        queryKey: ["withdraw-fee-coupons"],
      });
    },
    onError: (err) => {
      setFormError(
        getApiErrorMessage(
          err,
          editingId ? "Could not update coupon." : "Could not create coupon.",
        ),
      );
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async (row: WithdrawFeeCoupon) =>
      client
        .patch(`/admin/withdraw-fee-coupons/${row._id}`, {
          disabled: !row.disabled,
        })
        .then((r) => r.data),
    onMutate: () => {
      setToggleError(null);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["withdraw-fee-coupons"],
      });
    },
    onError: (err) => {
      setToggleError(
        getApiErrorMessage(err, "Could not update this withdraw-fee coupon."),
      );
    },
  });

  const bulkDisableMutation = useMutation({
    mutationFn: async (ids: readonly string[]) =>
      bulkDisableWithdrawFeeCoupons(
        ids,
        (id) =>
          client.patch(`/admin/withdraw-fee-coupons/${id}`, {
            disabled: true,
          }),
        {
          describeError: (err) =>
            getApiErrorMessage(err, "Could not disable this coupon."),
          onProgress: (done, total) => setBulkProgress({ done, total }),
        },
      ),
    onMutate: (ids) => {
      setBulkResult(null);
      setBulkError(null);
      setBulkProgress({ done: 0, total: ids.length });
    },
    onSuccess: async (result) => {
      setBulkResult(result);
      // Keep only the rows that failed selected, so a retry is one click.
      setSelectedIds(result.failed.map((failure) => failure.id));
      await queryClient.invalidateQueries({
        queryKey: ["withdraw-fee-coupons"],
      });
    },
    onError: (err) => {
      setBulkError(getApiErrorMessage(err, "Could not disable the coupons."));
    },
    onSettled: () => {
      setBulkProgress(null);
    },
  });

  const rows = data?.data ?? [];
  // The system view never shows or acts on a team coupon, even if a list
  // (for example mock mode) returned one.
  const visibleRows = systemView
    ? rows.filter(isSystemIssuedWithdrawFeeCoupon)
    : rows;
  const selectableIds: ReadonlySet<string> = new Set(
    systemView && canToggleSystemIssued
      ? selectableForBulkDisable(visibleRows).map((row) => row._id)
      : [],
  );
  // Selection is derived against the rows on screen, so an id that left the
  // page (or was disabled by a refetch) can never be acted on.
  const effectiveSelectedIds = selectedIds.filter((id) =>
    selectableIds.has(id),
  );
  const bulkFailureReasons = bulkResult
    ? distinctBulkDisableFailureReasons(bulkResult.failed)
    : [];

  const changeSourceView = (next: WithdrawFeeCouponSourceView) => {
    setSourceView(next);
    setPage(1);
    setSelectedIds([]);
    setBulkResult(null);
    setBulkError(null);
    setToggleError(null);
    setFormOpen(false);
    setEditingId(null);
  };
  const changePage = (next: number) => {
    setPage(next);
    setSelectedIds([]);
  };
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };
  const toggleAllSelected = () => {
    setSelectedIds(
      effectiveSelectedIds.length === selectableIds.size
        ? []
        : [...selectableIds],
    );
  };

  const loadError = useMemo(
    () =>
      isError
        ? getApiErrorMessage(
            error,
            "Couldn't load withdraw-fee coupons. Refresh or contact an admin.",
          )
        : null,
    [error, isError],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {systemView ? (
          <div className="max-w-2xl space-y-2">
            <p className="text-head-sm text-gray-600 dark:text-gray-400">
              Free-withdrawal coupons that Daily Rewards issues when a member
              completes a 7-day cycle. Each one belongs to one member and waives
              one bank-transfer fee. Terms are fixed at issue, so they can only
              be enabled or disabled.
              {canToggleSystemIssued
                ? " To revoke coupons during an incident, select them and disable."
                : null}
            </p>
            {canToggleSystemIssued ? null : (
              <p
                className="text-head-sm text-gray-800 dark:text-gray-300"
                role="note"
              >
                Only a superadmin can enable or disable these coupons. Ask a
                superadmin to revoke them during an incident.
              </p>
            )}
          </div>
        ) : (
          <p className="max-w-2xl text-sm text-gray-500 dark:text-gray-400">
            GoGoCash team codes for the bank-transfer withdrawal fee. Shop
            merchant codes stay on Coupon History. Full fee waiver plus 12 uses
            per user is twelve free withdrawals.
          </p>
        )}
        {canManage && !systemView ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={SUPPORT_BUTTON_CLASS}
              onClick={() => {
                setEditingId(null);
                setCodeMode("generate");
                setForm({ ...EMPTY_FORM, code: randomCode() });
                setFormOpen(true);
                setFormError(null);
              }}
            >
              Create fee coupon
            </button>
            <button
              type="button"
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600"
              onClick={() => {
                setEditingId(null);
                setCodeMode("generate");
                setForm(twelveFreeWithdrawalsForm(randomCode()));
                setFormOpen(true);
                setFormError(null);
              }}
            >
              12 free withdrawals
            </button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="block max-w-sm text-sm">
          <span className="mb-1 block text-gray-600 dark:text-gray-400">
            Search
          </span>
          <input
            aria-label="Search fee coupons"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={systemView ? "Coupon code" : "Code or coupon name"}
            role="searchbox"
            type="search"
            value={search}
          />
        </label>
        <label className="text-head-sm block max-w-xs">
          <span className="mb-1 block text-gray-600 dark:text-gray-400">
            Source
          </span>
          <ControlSelect
            aria-label="Coupon source"
            onChange={(event) =>
              changeSourceView(
                parseWithdrawFeeCouponSourceView(event.target.value),
              )
            }
            value={sourceView}
          >
            {WITHDRAW_FEE_COUPON_SOURCE_VIEW_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </ControlSelect>
        </label>
      </div>

      {systemView && canToggleSystemIssued ? (
        <div className="flex flex-wrap items-center gap-3">
          <ControlButton
            disabled={
              effectiveSelectedIds.length === 0 || bulkDisableMutation.isPending
            }
            onClick={() => setBulkConfirmOpen(true)}
            role="danger"
            size="S"
          >
            {bulkProgress
              ? `Disabling… ${bulkProgress.done} of ${bulkProgress.total}`
              : `Disable selected (${effectiveSelectedIds.length})`}
          </ControlButton>
          {bulkResult ? (
            <p
              className="text-head-sm text-gray-800 dark:text-gray-300"
              role="status"
            >
              Disabled {bulkResult.disabled.length} of{" "}
              {couponCount(bulkResult.total)}.
            </p>
          ) : null}
        </div>
      ) : null}

      {bulkResult && bulkResult.failed.length > 0 ? (
        <p className="text-head-sm text-red-500" role="alert">
          {couponCount(bulkResult.failed.length)} could not be disabled:{" "}
          {bulkFailureReasons.join(" · ")}
        </p>
      ) : null}

      {bulkError ? (
        <p className="text-head-sm text-red-500" role="alert">
          {bulkError}
        </p>
      ) : null}

      {loadError ? <p className="text-error-500 text-sm">{loadError}</p> : null}

      {toggleError ? (
        <p className="text-error-500 text-sm" role="alert">
          {toggleError}
        </p>
      ) : null}

      {formOpen ? (
        <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
          <h3 className="mb-3 text-base font-semibold text-gray-800 dark:text-white/90">
            {editingId ? "Edit withdraw-fee coupon" : "New withdraw-fee coupon"}
          </h3>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="text-sm">
              <span className="mb-1 block text-gray-600 dark:text-gray-400">
                Code
              </span>
              {editingId == null ? (
                <div
                  role="radiogroup"
                  aria-label="Code source"
                  className="mb-2 flex flex-wrap gap-3"
                >
                  <label className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                    <input
                      type="radio"
                      name="withdraw-fee-code-mode"
                      checked={codeMode === "generate"}
                      onChange={() => {
                        setCodeMode("generate");
                        if (!form.code) {
                          setForm((prev) => ({ ...prev, code: randomCode() }));
                        }
                      }}
                    />
                    Generate
                  </label>
                  <label className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                    <input
                      type="radio"
                      name="withdraw-fee-code-mode"
                      checked={codeMode === "custom"}
                      onChange={() => setCodeMode("custom")}
                    />
                    Custom
                  </label>
                </div>
              ) : null}
              <div className="flex gap-2">
                <input
                  aria-label="Coupon code"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
                  value={form.code}
                  disabled={editingId != null || codeMode === "generate"}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      code: e.target.value.toUpperCase(),
                    }))
                  }
                />
                {editingId == null && codeMode === "generate" ? (
                  <button
                    type="button"
                    className="shrink-0 rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600"
                    onClick={() =>
                      setForm((prev) => ({ ...prev, code: randomCode() }))
                    }
                  >
                    Generate
                  </button>
                ) : null}
              </div>
              <span className="mt-1 block text-xs text-gray-500">
                {editingId
                  ? "Code cannot change after save."
                  : codeMode === "custom"
                    ? "Letters and numbers only, 3 to 32 characters."
                    : "We fill a unique code. Generate again for a new one."}
              </span>
            </div>
            <label className="text-sm">
              <span className="mb-1 block text-gray-600 dark:text-gray-400">
                Name
              </span>
              <input
                className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
                value={form.name}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, name: e.target.value }))
                }
              />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-gray-600 dark:text-gray-400">
                Discount mode
              </span>
              <select
                aria-label="Discount mode"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
                value={form.discount_mode}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    discount_mode: e.target.value as DiscountMode,
                  }))
                }
              >
                <option value="fixed">Fixed THB off fee</option>
                <option value="percent">Percent off fee</option>
                <option value="waive">Full fee waiver</option>
              </select>
            </label>
            {form.discount_mode !== "waive" ? (
              <label className="text-sm">
                <span className="mb-1 block text-gray-600 dark:text-gray-400">
                  Discount value
                </span>
                <input
                  type="number"
                  min={0}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
                  value={form.discount_value}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      discount_value: e.target.value,
                    }))
                  }
                />
              </label>
            ) : null}
            <div className="text-sm">
              <label
                className="mb-1 block text-gray-600 dark:text-gray-400"
                htmlFor="withdraw-fee-coupon-start"
              >
                Start date
              </label>
              <DatePicker
                id="withdraw-fee-coupon-start"
                className="text-head-sm h-11 w-full rounded-lg border border-gray-300 px-3 text-gray-800 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                value={form.start_at}
                clearable
                maxDate={form.end_at || undefined}
                onValueChange={(next) =>
                  setForm((prev) => ({ ...prev, start_at: next }))
                }
              />
            </div>
            <div className="text-sm">
              <label
                className="mb-1 block text-gray-600 dark:text-gray-400"
                htmlFor="withdraw-fee-coupon-end"
              >
                End date
              </label>
              <DatePicker
                id="withdraw-fee-coupon-end"
                className="text-head-sm h-11 w-full rounded-lg border border-gray-300 px-3 text-gray-800 lg:h-9 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                value={form.end_at}
                clearable
                minDate={form.start_at || undefined}
                onValueChange={(next) =>
                  setForm((prev) => ({ ...prev, end_at: next }))
                }
              />
            </div>
            <label className="text-sm">
              <span className="mb-1 block text-gray-600 dark:text-gray-400">
                Uses per user
              </span>
              <input
                type="number"
                min={1}
                max={1000}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
                value={form.usage_per_user}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    usage_per_user: e.target.value,
                  }))
                }
              />
              <span className="mt-1 block text-xs text-gray-500">
                Each paid withdrawal spends one use. 12 + full fee waiver = 12
                free withdrawals.
              </span>
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                checked={form.unlimited_quantity}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    unlimited_quantity: e.target.checked,
                  }))
                }
              />
              Unlimited total quantity
            </label>
            {!form.unlimited_quantity ? (
              <label className="text-sm">
                <span className="mb-1 block text-gray-600 dark:text-gray-400">
                  Total quantity
                </span>
                <input
                  type="number"
                  min={1}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900"
                  value={form.quantity}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, quantity: e.target.value }))
                  }
                />
              </label>
            ) : null}
          </div>
          {formError ? (
            <p className="text-error-500 mt-3 text-sm">{formError}</p>
          ) : null}
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              className={SUPPORT_BUTTON_CLASS}
              disabled={saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              {saveMutation.isPending ? "Saving…" : "Save coupon"}
            </button>
            <button
              type="button"
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600"
              onClick={() => {
                setFormOpen(false);
                setEditingId(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {isLoading ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : loadError ? null : visibleRows.length === 0 ? (
        <NoData />
      ) : systemView ? (
        <SystemIssuedCouponTable
          canToggle={canToggleSystemIssued}
          onToggleAll={toggleAllSelected}
          onToggleDisabled={(row) => toggleMutation.mutate(row)}
          onToggleSelected={toggleSelected}
          rows={visibleRows}
          selectableIds={selectableIds}
          selectedIds={effectiveSelectedIds}
          toggleBusy={toggleMutation.isPending}
        />
      ) : (
        <div
          className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-gray-200 dark:border-gray-800`}
        >
          <table className="min-w-full text-left text-sm">
            <thead className="bg-gray-50 text-gray-600 dark:bg-white/[0.03] dark:text-gray-400">
              <tr>
                <th className="px-3 py-2 font-medium">Code</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Discount</th>
                <th className="px-3 py-2 font-medium">Per user</th>
                <th className="px-3 py-2 font-medium">Used</th>
                <th className="px-3 py-2 font-medium">Window</th>
                <th className="px-3 py-2 font-medium">Status</th>
                {canManage ? (
                  <th className="px-3 py-2 font-medium">Actions</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr
                  key={row._id}
                  className="border-t border-gray-100 dark:border-gray-800"
                >
                  <td className="px-3 py-2 font-mono text-gray-800 dark:text-white/90">
                    {row.code}
                  </td>
                  <td className="px-3 py-2 text-gray-700 dark:text-gray-300">
                    {row.name}
                  </td>
                  <td className="px-3 py-2 text-gray-700 dark:text-gray-300">
                    {formatDiscount(row)}
                  </td>
                  <td className="px-3 py-2 text-gray-700 dark:text-gray-300">
                    {row.usage_per_user}{" "}
                    {row.usage_per_user === 1 ? "use" : "uses"}
                  </td>
                  <td className="px-3 py-2 text-gray-700 dark:text-gray-300">
                    {row.unlimited_quantity
                      ? `${row.quantity_used} / ∞`
                      : `${row.quantity_used} / ${row.quantity ?? 0}`}
                  </td>
                  <td className="px-3 py-2 text-gray-700 dark:text-gray-300">
                    {formatDate(row.start_at)} – {formatDate(row.end_at)}
                  </td>
                  <td className="px-3 py-2">
                    {(() => {
                      const status = getWithdrawFeeCouponStatus(row);
                      return (
                        <span
                          className={`${STATUS_BADGE_BASE} ${STATUS_CLASSES[status]}`}
                        >
                          {status}
                        </span>
                      );
                    })()}
                  </td>
                  {canManage ? (
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-3">
                        {/* A system-issued coupon's terms are fixed; the API
                            accepts only enable/disable for it, and only from
                            a superadmin. */}
                        {isSystemIssuedWithdrawFeeCoupon(row) ? null : (
                          <button
                            type="button"
                            className="text-brand-500 text-sm underline"
                            onClick={() => {
                              setEditingId(row._id);
                              setCodeMode("custom");
                              setForm(rowToForm(row));
                              setFormOpen(true);
                              setFormError(null);
                            }}
                          >
                            Edit
                          </button>
                        )}
                        {isSystemIssuedWithdrawFeeCoupon(row) &&
                        !canToggleSystemIssued ? null : (
                          <button
                            type="button"
                            className="text-brand-500 text-sm underline"
                            disabled={toggleMutation.isPending}
                            onClick={() => toggleMutation.mutate(row)}
                          >
                            {row.disabled ? "Enable" : "Disable"}
                          </button>
                        )}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(data?.total ?? 0) > 0 ? (
        <AdminPaginationBar
          limit={limit}
          onPageChange={changePage}
          page={page}
          total={data?.total ?? 0}
          totalPages={Math.max(1, Math.ceil((data?.total ?? 0) / limit))}
        />
      ) : null}

      <ConfirmDialog
        busy={bulkDisableMutation.isPending}
        confirmLabel={`Disable ${couponCount(effectiveSelectedIds.length)}`}
        description="Members can't use a disabled coupon. Each one is disabled as its own audited change, and you can enable any of them again later."
        isOpen={bulkConfirmOpen}
        onCancel={() => setBulkConfirmOpen(false)}
        onConfirm={() => {
          setBulkConfirmOpen(false);
          bulkDisableMutation.mutate([...effectiveSelectedIds]);
        }}
        title={`Disable ${effectiveSelectedIds.length} Daily Rewards ${effectiveSelectedIds.length === 1 ? "coupon" : "coupons"}?`}
      />
    </div>
  );
}
