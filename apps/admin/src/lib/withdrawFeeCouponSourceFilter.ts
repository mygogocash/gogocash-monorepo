/**
 * Source filter for the Withdraw Fee Coupons list.
 *
 * Daily Rewards issues one free-withdrawal (fee waiver) coupon per completed
 * 7-day cycle, bound to one member. The API hides those system-issued coupons
 * from `GET /admin/withdraw-fee-coupons` unless `?source=daily_checkin` is
 * sent, so the team list reads exactly as it did before they existed. This
 * module owns the view vocabulary, the list request shape, the redemption
 * reading, and the bulk-disable runner that is the incident revoke path.
 *
 * Coupon codes are bearer secrets bound to a member. Nothing here logs them.
 */

export const WITHDRAW_FEE_COUPON_SOURCE_VIEWS = [
  "admin",
  "daily_checkin",
] as const;

export type WithdrawFeeCouponSourceView =
  (typeof WITHDRAW_FEE_COUPON_SOURCE_VIEWS)[number];

/** The `source` value the API writes on Daily Rewards coupons. */
const DAILY_CHECKIN_SOURCE = "daily_checkin";

export const WITHDRAW_FEE_COUPON_SOURCE_VIEW_OPTIONS: ReadonlyArray<{
  value: WithdrawFeeCouponSourceView;
  label: string;
}> = [
  { value: "admin", label: "Team coupons" },
  { value: "daily_checkin", label: "System-issued (Daily Rewards)" },
];

/**
 * The fields this module reads. `WithdrawFeeCoupon` in the table satisfies it
 * structurally, so this file never imports the component.
 */
export type SourceFilterCouponRow = {
  _id: string;
  source?: string | null;
  assigned_user_id?: string | null;
  disabled: boolean;
  end_at: string;
  quantity?: number;
  quantity_used: number;
};

/** Anything but the exact opt-in value falls back to the team view. */
export function parseWithdrawFeeCouponSourceView(
  raw: unknown,
): WithdrawFeeCouponSourceView {
  return raw === DAILY_CHECKIN_SOURCE ? "daily_checkin" : "admin";
}

/**
 * The team view sends no `source` key at all, so its request is byte-for-byte
 * the one the list sent before system-issued coupons existed.
 */
export function withdrawFeeCouponListParams(input: {
  limit: number;
  page: number;
  search: string;
  source: WithdrawFeeCouponSourceView;
}): {
  limit: number;
  page: number;
  search: string | undefined;
  source?: "daily_checkin";
} {
  const base = {
    limit: input.limit,
    page: input.page,
    search: input.search || undefined,
  };
  return input.source === "daily_checkin"
    ? { ...base, source: "daily_checkin" }
    : base;
}

/**
 * The revoke view uses the API's maximum page (100) so an incident bulk
 * disable covers as many coupons per pass as the server allows.
 */
export function withdrawFeeCouponPageSize(
  view: WithdrawFeeCouponSourceView,
): number {
  return view === "daily_checkin" ? 100 : 25;
}

export function isSystemIssuedWithdrawFeeCoupon(
  row: Pick<SourceFilterCouponRow, "source">,
): boolean {
  return row.source === DAILY_CHECKIN_SOURCE;
}

/**
 * Only a superadmin may enable or disable a system-issued coupon (owner
 * decision 2026-09-27). The API treats every change to a waive coupon as
 * superadmin-only, so any other role gets a read-only view instead of a 403.
 * `super_admin` is the mock session's id for the same role, as in the other
 * superadmin gates here; the API rule is unchanged and still decides.
 */
export function mayToggleSystemIssuedWithdrawFeeCoupons(
  apiRole: string | null | undefined,
): boolean {
  return apiRole === "superadmin" || apiRole === "super_admin";
}

export type DailyRewardsCouponRedemption =
  "Unused" | "Redeemed" | "Expired" | "Disabled";

/**
 * Redemption status for a system-issued coupon. Redeemed wins over every other
 * state because the waiver has already been paid for; the enable/disable
 * control still shows whether the coupon is switched off. The issuer always
 * grants exactly one use, so a missing `quantity` reads as 1.
 */
export function dailyRewardsCouponRedemption(
  row: SourceFilterCouponRow,
  now = new Date(),
): DailyRewardsCouponRedemption {
  const quantity = row.quantity ?? 1;
  if (row.quantity_used >= quantity) return "Redeemed";
  if (row.disabled) return "Disabled";
  if (now.getTime() > new Date(row.end_at).getTime()) return "Expired";
  return "Unused";
}

/**
 * Rows a bulk disable may act on: enabled coupons that are really
 * system-issued. The source check is a guard, not a formality — if a list ever
 * returned a team coupon in this view, a revoke must not switch it off.
 */
export function selectableForBulkDisable<T extends SourceFilterCouponRow>(
  rows: readonly T[],
): T[] {
  return rows.filter(
    (row) => isSystemIssuedWithdrawFeeCoupon(row) && !row.disabled,
  );
}

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const pad2 = (n: number): string => String(n).padStart(2, "0");

/**
 * `dd/mm/yyyy` on the Bangkok calendar (UTC+7, no DST), whatever the
 * operator's browser timezone. Daily Rewards expiries are Bangkok end of day,
 * so a local-time date would read a day late east of Bangkok.
 */
export function formatBangkokDate(input: string | null | undefined): string {
  if (!input) return "—";
  const ms = new Date(input).getTime();
  if (Number.isNaN(ms)) return "—";
  const bangkok = new Date(ms + BANGKOK_UTC_OFFSET_MS);
  return `${pad2(bangkok.getUTCDate())}/${pad2(bangkok.getUTCMonth() + 1)}/${bangkok.getUTCFullYear()}`;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * GoGoCash Users searches an exact 24-hex id against `_id`, so this lands the
 * operator on the assigned member. Anything else gets no link.
 */
export function memberSearchHref(id: string | null | undefined): string | null {
  if (typeof id !== "string" || !OBJECT_ID.test(id)) return null;
  return `/users?search=${encodeURIComponent(id)}`;
}

export type BulkDisableFailure = { id: string; message: string };

export type BulkDisableResult = {
  disabled: string[];
  failed: BulkDisableFailure[];
  total: number;
};

const DEFAULT_BULK_CONCURRENCY = 4;

/**
 * Disables each coupon through the existing single-coupon PATCH, a few at a
 * time. There is no bulk endpoint: every disable stays one audited,
 * server-authorised write. A failure never stops the rest; it is returned with
 * the server's reason so the operator can see it and retry just those rows.
 * Never throws.
 */
export async function bulkDisableWithdrawFeeCoupons(
  ids: readonly string[],
  disableOne: (id: string) => Promise<unknown>,
  options: {
    concurrency?: number;
    describeError: (error: unknown) => string;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<BulkDisableResult> {
  const queue = [...new Set(ids)];
  const total = queue.length;
  const disabled: string[] = [];
  const failed: BulkDisableFailure[] = [];
  const workers = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_BULK_CONCURRENCY, total),
  );
  let next = 0;
  let done = 0;

  async function worker(): Promise<void> {
    while (next < total) {
      const id = queue[next];
      next += 1;
      try {
        await disableOne(id);
        disabled.push(id);
      } catch (error) {
        failed.push({ id, message: options.describeError(error) });
      }
      done += 1;
      options.onProgress?.(done, total);
    }
  }

  if (total > 0) {
    await Promise.all(Array.from({ length: workers }, () => worker()));
  }
  // Report in selection order, not completion order.
  const order = new Map(queue.map((id, index) => [id, index]));
  const byOrder = (a: string, b: string) =>
    (order.get(a) ?? 0) - (order.get(b) ?? 0);
  disabled.sort(byOrder);
  failed.sort((a, b) => byOrder(a.id, b.id));
  return { disabled, failed, total };
}

/** Distinct server reasons, first-seen order, with a count when repeated. */
export function distinctBulkDisableFailureReasons(
  failed: readonly BulkDisableFailure[],
): string[] {
  const counts = new Map<string, number>();
  for (const { message } of failed) {
    counts.set(message, (counts.get(message) ?? 0) + 1);
  }
  return [...counts].map(([message, count]) =>
    count > 1 ? `${message} (${count})` : message,
  );
}
