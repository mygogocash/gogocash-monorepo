import type { CouponRequestForm } from "@/types/coupon";

export type CouponSubmitPayload = {
  name: string;
  description: string;
  code: string;
  offer_id: string;
  start_date: string;
  end_date: string;
  eligibility: string;
  min_spend: string;
  discount: number;
  quantity: number;
  link: string;
  disabled: boolean;
  code_enabled: boolean;
  one_time_use_enabled?: boolean;
  usage_per_user?: number;
  unlimited_amount_enabled: boolean;
  max_cap_enabled?: boolean;
  max_cap?: number;
  max_cap_currency?: string;
  min_spend_currency?: string;
  discount_type?: "percent" | "cash";
  discount_currency?: string;
  start_time: string;
  end_time: string;
  terms_and_conditions?: string;
  id?: string;
};

/** JSON body for POST /offer/update-coupon (no file fields — must not use FormData). */
export function buildCouponSubmitPayload(
  form: CouponRequestForm,
  options: { discount: number; quantity: number; today: string },
): CouponSubmitPayload {
  const payload: CouponSubmitPayload = {
    name: form.name,
    description: form.description ?? "",
    code: form.code_enabled ? form.code : "",
    offer_id: form.offer_id,
    // Owner, 2026-09-05: the form stopped asking for a start date. A coupon is live from
    // the moment it is saved, which is what the customer card's "Now to <end
    // date>" promises. The API still rejects an empty start_date, and an
    // already-scheduled coupon keeps whatever date it was given.
    start_date: form.start_date?.trim() || options.today,
    end_date: form.end_date,
    eligibility: form.eligibility ?? "",
    min_spend: form.min_spend_enabled ? form.min_spend : "",
    discount: options.discount,
    quantity: options.quantity,
    // Coupons open within their selected brand detail; legacy external URLs
    // are intentionally cleared on both create and edit (#314).
    link: "",
    disabled: Boolean(form.disabled),
    code_enabled: Boolean(form.code_enabled),
    unlimited_amount_enabled: Boolean(form.unlimited_amount_enabled),
    start_time: form.start_time?.trim() ?? "",
    end_time: form.end_time?.trim() ?? "",
  };

  const isEdit = Boolean(form.id);
  if (!isEdit) {
    const oneTimeUseEnabled = form.one_time_use_enabled ?? true;
    payload.one_time_use_enabled = oneTimeUseEnabled;
    payload.usage_per_user = oneTimeUseEnabled
      ? 1
      : Number(form.usage_per_user || 1);
  } else {
    if (form.one_time_use_enabled !== undefined) {
      payload.one_time_use_enabled = form.one_time_use_enabled;
    }
    if (String(form.usage_per_user ?? "").trim()) {
      payload.usage_per_user = form.one_time_use_enabled
        ? 1
        : Number(form.usage_per_user);
    }
  }

  if (form.max_cap_enabled !== undefined) {
    payload.max_cap_enabled = form.max_cap_enabled;
  }
  if (form.min_spend_enabled && form.min_spend_currency?.trim()) {
    payload.min_spend_currency = form.min_spend_currency.trim();
  }
  if (form.discount_type) {
    payload.discount_type = form.discount_type;
  }
  if (form.discount_type === "cash" && form.discount_currency?.trim()) {
    payload.discount_currency = form.discount_currency.trim();
  }
  if (form.terms_and_conditions !== undefined) {
    payload.terms_and_conditions = form.terms_and_conditions.trim();
  }

  if (form.max_cap_enabled) {
    payload.max_cap = Number(form.max_cap);
    if (form.max_cap_currency?.trim()) {
      payload.max_cap_currency = form.max_cap_currency.trim();
    }
  }

  if (form.id) {
    payload.id = form.id;
  }

  return payload;
}
