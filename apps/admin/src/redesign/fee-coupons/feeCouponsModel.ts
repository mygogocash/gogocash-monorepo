import {
  isHqCountrySet,
  isSuperadminApiRole,
  meetsApiRoleFloor,
  type AdminCountrySet,
} from "@/lib/rbac";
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

/**
 * What Add opens with below Super Admin (#5158): a percent off with a total
 * uses limit, the one kind the API takes from an Admin.
 */
export function boundedFeeCouponForm(now = new Date()): FeeCouponForm {
  return {
    ...emptyFeeCouponForm(now),
    discount_mode: "percent",
    discount_value: "10",
    unlimited_quantity: false,
    quantity: "100",
  };
}

/** The one market fee coupons run in, as the API's `FEE_COUPON_MARKET`. */
const FEE_COUPON_MARKET = "TH";

/**
 * Who the API takes a fee coupon write from (#5158), so Add, Edit and Switch
 * show only to them. `withdraw-fee-coupons.service.ts` refuses a country team
 * (`assertCanMutateGlobal`), markets without Thailand (`assertInScope`) and
 * any role below approver (`roleHasAccess`). That rank check knows the
 * built-in roles only, so a custom role is refused whatever it holds: no
 * permission stands in for rank here. A waiver, a fixed amount, 100% or no
 * limit also needs a Super Admin (`mayManageElevated`).
 */
export function feeCouponWriteAccess({
  apiRole,
  canMutateGlobal,
  countrySet,
}: {
  apiRole: unknown;
  canMutateGlobal: boolean;
  countrySet: AdminCountrySet;
}): { mayWrite: boolean; mayManageElevated: boolean } {
  const inMarket =
    isHqCountrySet(countrySet) || countrySet.includes(FEE_COUPON_MARKET);
  const mayWrite =
    canMutateGlobal && inMarket && meetsApiRoleFloor(apiRole, "approver");
  return {
    mayWrite,
    mayManageElevated: mayWrite && isSuperadminApiRole(apiRole),
  };
}

/**
 * True when only a Super Admin may save a coupon of this shape: the API's
 * `isElevatedCouponPrivilege`. The API checks the coupon as it will be after
 * the write, so this also covers switching such a coupon on. A write that
 * only switches one off skips that check (#5216, `feeCouponRowControls`).
 */
export function feeCouponNeedsSuperadmin(shape: {
  discount_mode: FeeDiscountMode;
  discount_value: number;
  unlimited_quantity: boolean;
}): boolean {
  if (shape.unlimited_quantity) return true;
  if (shape.discount_mode === "waive") return true;
  if (shape.discount_mode === "fixed") return true;
  return shape.discount_mode === "percent" && shape.discount_value >= 100;
}

/**
 * The row controls the API takes from this admin. Edit, and Switch on for a
 * coupon that is off, follow the write rule on the coupon's shape (#5158).
 * Switch off sends `{ disabled: true }` alone, which the API takes from any
 * admin who may write, whatever the coupon's kind (#5216, `isSwitchOffOnly`
 * in withdraw-fee-coupons.service.ts).
 */
export function feeCouponRowControls(
  access: { mayWrite: boolean; mayManageElevated: boolean },
  row: Pick<
    FeeCoupon,
    "disabled" | "discount_mode" | "discount_value" | "unlimited_quantity"
  >,
): { mayEdit: boolean; maySwitch: boolean } {
  const mayEdit =
    access.mayWrite &&
    (access.mayManageElevated || !feeCouponNeedsSuperadmin(row));
  return { mayEdit, maySwitch: row.disabled ? mayEdit : access.mayWrite };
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
    // A limited coupon stored without a total is used up for members (the fee
    // engine refuses it), so its box starts empty and a save needs a real
    // total. A coupon with no limit keeps 100 for when No limit is unticked.
    quantity:
      typeof row.quantity === "number"
        ? String(row.quantity)
        : row.unlimited_quantity
          ? "100"
          : "",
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
  // A limited coupon with no total is used up, as the fee engine treats it
  // (`resolve-withdraw-fee.ts`), so it never reads Live.
  if (
    !row.unlimited_quantity &&
    (typeof row.quantity !== "number" || row.quantity_used >= row.quantity)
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
  // A code is a bearer key to a fee cut, so it comes from the CSPRNG. The 32
  // letters divide 256, so `byte % 32` favours none of them.
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let out = "GGC";
  for (const byte of bytes) {
    out += alphabet[byte % alphabet.length]!;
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

/** A money box: digits, and at most 2 decimals. */
const MONEY_BOX = /^\d+(\.\d{1,2})?$/;
/** A count box: a whole number. */
const WHOLE_BOX = /^\d+$/;

/**
 * True when Save may send the form (#5158). It refuses what the API refuses:
 * a percent over 100, total uses that are not a whole number of at least 1,
 * uses per member that are not a whole number from 1 to 1000, an end before
 * the start and, below Super Admin, any kind only a Super Admin may save. It
 * also refuses more than 2 decimals: 10.554 would list as 10.55 THB off while
 * the fee engine takes 10.56.
 */
export function formCanSave(
  form: FeeCouponForm,
  editingId: string | null,
  { mayManageElevated }: { mayManageElevated: boolean },
): boolean {
  if (!form.name.trim()) return false;
  if (!form.start_at || !form.end_at) return false;
  // Both boxes are YYYY-MM-DD, so text order is day order. One day is fine:
  // it runs from 00:00 to the last millisecond of that Bangkok day.
  if (form.end_at < form.start_at) return false;
  if (!editingId && form.codeSource === "custom" && !form.code.trim()) {
    return false;
  }
  if (form.discount_mode !== "waive") {
    const value = form.discount_value.trim();
    if (!MONEY_BOX.test(value) || !(Number(value) > 0)) return false;
    if (form.discount_mode === "percent" && Number(value) > 100) return false;
  }
  const perMember = form.usage_per_user.trim();
  if (!WHOLE_BOX.test(perMember)) return false;
  if (Number(perMember) < 1 || Number(perMember) > 1000) return false;
  if (!form.unlimited_quantity) {
    const total = form.quantity.trim();
    if (!WHOLE_BOX.test(total) || Number(total) < 1) return false;
  }
  return (
    mayManageElevated ||
    !feeCouponNeedsSuperadmin({
      discount_mode: form.discount_mode,
      discount_value: Number(form.discount_value),
      unlimited_quantity: form.unlimited_quantity,
    })
  );
}
