import {
  changedFeeCouponFields,
  feeCouponDayOf,
  feeCouponEndAt,
  feeCouponStartAt,
} from "@/lib/withdrawFeeCouponWire";
import { formatDateTimeLine, formatMoney } from "@/redesign/format";

import type {
  FeeCoupon,
  FeeCouponEditBody,
  FeeDiscountMode,
} from "./feeCouponApi";

export type FeeCouponStatusWords =
  "Live" | "Starts later" | "Ended" | "Off" | "Run out";

export type FeeCouponFrameKey = "live" | "used" | "ended";

export type FeeCouponForm = {
  code: string;
  codeSource: "generate" | "custom";
  name: string;
  discount_mode: FeeDiscountMode;
  discount_value: string;
  currency: string;
  start_at: string;
  end_at: string;
  usage_per_user: string;
  unlimited_quantity: boolean;
  quantity: string;
  disabled: boolean;
};

export function emptyFeeCouponForm(now = new Date()): FeeCouponForm {
  // Bangkok days (#5157): between 00:00 and 07:00 the UTC day is yesterday.
  const start = feeCouponDayOf(now);
  const end = feeCouponDayOf(now.getTime() + 30 * 86400000);
  return {
    code: "",
    codeSource: "generate",
    name: "",
    discount_mode: "fixed",
    discount_value: "10",
    currency: "THB",
    start_at: start,
    end_at: end,
    usage_per_user: "1",
    unlimited_quantity: true,
    quantity: "100",
    disabled: false,
  };
}

/** Classic “12 free withdrawals” preset — keep currency as THB for a new coupon. */
export function twelveFreeWithdrawalsForm(
  code: string,
  now = new Date(),
): FeeCouponForm {
  const base = emptyFeeCouponForm(now);
  return {
    ...base,
    code,
    codeSource: "generate",
    name: "12 free withdrawals",
    discount_mode: "waive",
    discount_value: "0",
    currency: "THB",
    end_at: feeCouponDayOf(now.getTime() + 365 * 86400000),
    usage_per_user: "12",
    unlimited_quantity: true,
  };
}

export function feeCouponToForm(row: FeeCoupon): FeeCouponForm {
  return {
    code: row.code,
    codeSource: "custom",
    name: row.name,
    discount_mode: row.discount_mode,
    discount_value: String(row.discount_value),
    // Keep the coupon's own currency — do not force THB (#4784).
    currency: row.currency || "THB",
    start_at: feeCouponDayOf(row.start_at),
    end_at: feeCouponDayOf(row.end_at),
    usage_per_user: String(row.usage_per_user),
    unlimited_quantity: row.unlimited_quantity,
    quantity: String(row.quantity ?? 100),
    disabled: row.disabled,
  };
}

export function feeCouponStatusWords(
  row: Pick<
    FeeCoupon,
    | "disabled"
    | "start_at"
    | "end_at"
    | "unlimited_quantity"
    | "quantity"
    | "quantity_used"
  >,
  now = new Date(),
): FeeCouponStatusWords {
  if (row.disabled) return "Off";
  if (now.getTime() < new Date(row.start_at).getTime()) return "Starts later";
  if (now.getTime() > new Date(row.end_at).getTime()) return "Ended";
  if (
    !row.unlimited_quantity &&
    row.quantity !== undefined &&
    row.quantity_used >= row.quantity
  ) {
    return "Run out";
  }
  return "Live";
}

export function feeTakesOffWords(row: {
  discount_mode: FeeDiscountMode;
  discount_value: number;
  currency: string;
}): string {
  if (row.discount_mode === "waive") return "Full fee waiver";
  if (row.discount_mode === "percent") {
    return `${row.discount_value}% off the fee`;
  }
  return `${formatMoney(row.discount_value, row.currency || "THB")} off the fee`;
}

export function feeCouponTitle(row: Pick<FeeCoupon, "name" | "code">): {
  title: string;
  sub: string;
} {
  const name = row.name.trim();
  if (!name) {
    return { title: "Made by the system", sub: row.code };
  }
  return { title: name, sub: row.code };
}

export function feeCouponWindow(
  row: Pick<FeeCoupon, "start_at" | "end_at">,
): string {
  return `${formatDateTimeLine(row.start_at)} – ${formatDateTimeLine(row.end_at)}`;
}

export function isFeeCouponLive(row: FeeCoupon, now = new Date()): boolean {
  return feeCouponStatusWords(row, now) === "Live";
}

export function isFeeCouponEnded(row: FeeCoupon, now = new Date()): boolean {
  const status = feeCouponStatusWords(row, now);
  return status === "Ended" || status === "Run out" || status === "Off";
}

export function randomFeeCouponCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "GGC";
  for (let i = 0; i < 6; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]!;
  }
  return out;
}

export function buildFeeCouponSavePayload(
  form: FeeCouponForm,
  {
    editingId,
  }: {
    editingId: string | null;
  },
): {
  name: string;
  discount_mode: FeeDiscountMode;
  discount_value: number;
  currency: string;
  start_at: string;
  end_at: string;
  unlimited_quantity: boolean;
  quantity?: number;
  usage_per_user: number;
  disabled: boolean;
  applies_to: string[];
  code?: string;
} {
  const code =
    form.codeSource === "generate" && !editingId
      ? form.code.trim() || randomFeeCouponCode()
      : form.code.trim();

  return {
    name: form.name.trim(),
    discount_mode: form.discount_mode,
    discount_value:
      form.discount_mode === "waive" ? 0 : Number(form.discount_value) || 0,
    currency: (form.currency || "THB").trim().toUpperCase() || "THB",
    start_at: feeCouponStartAt(form.start_at),
    end_at: feeCouponEndAt(form.end_at),
    unlimited_quantity: form.unlimited_quantity,
    quantity: form.unlimited_quantity ? undefined : Number(form.quantity) || 0,
    usage_per_user: Number(form.usage_per_user) || 1,
    disabled: form.disabled,
    applies_to: ["bank_transfer"],
    ...(editingId ? {} : { code }),
  };
}

/** What an edit compares: the save body less `code` and `applies_to`. */
function feeCouponEditFields(form: FeeCouponForm, editingId: string) {
  const {
    applies_to: _appliesTo,
    code: _code,
    ...fields
  } = buildFeeCouponSavePayload(form, { editingId });
  return fields;
}

/**
 * An edit's PATCH body: only the keys whose value differs from the coupon as
 * it was loaded when Edit was pressed (#5157). Both sides go through
 * `buildFeeCouponSavePayload`, so an untouched box is never re-sent because of
 * formatting. A stale form cannot switch a coupon back on, and a coupon saved
 * on UTC days keeps its window until a date box changes. `applies_to` has no
 * control, so an edit never sends it.
 */
export function buildFeeCouponEditBody(
  form: FeeCouponForm,
  from: FeeCouponForm,
  editingId: string,
): FeeCouponEditBody {
  const next = feeCouponEditFields(form, editingId);
  return changedFeeCouponFields(next, feeCouponEditFields(from, editingId));
}

export function formCanSave(
  form: FeeCouponForm,
  editingId: string | null,
): boolean {
  if (!form.name.trim()) return false;
  if (!form.start_at || !form.end_at) return false;
  if (!editingId && form.codeSource === "custom" && !form.code.trim()) {
    return false;
  }
  if (form.discount_mode !== "waive" && !(Number(form.discount_value) > 0)) {
    return false;
  }
  if (!(Number(form.usage_per_user) >= 1)) return false;
  return true;
}
