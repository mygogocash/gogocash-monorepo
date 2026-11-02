"use client";

import { useQuery } from "@tanstack/react-query";
import { type FormEvent } from "react";

import { COUPON_FORM_DEFAULTS } from "@/lib/couponForm";
import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import type { CouponRequestForm } from "@/types/coupon";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StatusPill from "../ui/StatusPill";
import { couponStatusWords } from "./couponsModel";

export type CouponEditorProps = {
  open: boolean;
  mode: "add" | "edit";
  form: CouponRequestForm;
  onChange: (next: CouponRequestForm) => void;
  onClose: () => void;
  onSave: () => void;
  busy?: boolean;
  readOnly?: boolean;
  error?: string | null;
  /** Brand label when editing and offers list has not loaded the pick yet. */
  brandFallback?: string;
};

/**
 * Add / Edit coupon side panel (boards 1C + edit). Roomy 440px.
 * Fields from page 48: brand, name, code, amount or %, max cap, minimum
 * spend, how many codes, uses per member, who can see it, dates.
 */
export default function CouponEditor({
  open,
  mode,
  form,
  onChange,
  onClose,
  onSave,
  busy = false,
  readOnly = false,
  error = null,
  brandFallback = "",
}: CouponEditorProps) {
  const brandsQ = useQuery({
    queryKey: offersListQueryKey({
      search: "",
      limit: 100,
      page: 1,
      country: "",
    }),
    queryFn: () =>
      fetchOffersList({ search: "", limit: 100, page: 1, country: "" }),
    enabled: open,
    staleTime: 30_000,
  });

  const brandOptions = (brandsQ.data?.data ?? []).map((offer) => ({
    value: offer._id,
    label: getOfferDisplayName(offer),
  }));
  if (
    form.offer_id &&
    !brandOptions.some((option) => option.value === form.offer_id)
  ) {
    brandOptions.unshift({
      value: form.offer_id,
      label: brandFallback || form.offer_id,
    });
  }

  const title =
    mode === "add" ? "Add a coupon" : form.name.trim() || "Edit coupon";
  const statusWord =
    mode === "edit"
      ? couponStatusWords({
          ...COUPON_FORM_DEFAULTS,
          ...form,
          disabled: Boolean(form.disabled),
          quantity: form.unlimited_amount_enabled
            ? 0
            : Number(form.available_code_amount || 0),
          quantity_used: 0,
        })
      : "Live";

  const discountIsPercent = form.discount_type !== "cash";
  const canSave =
    Boolean(form.name.trim()) &&
    Boolean(form.offer_id) &&
    Boolean(form.end_date) &&
    form.discount_type != null &&
    Number(form.discount) > 0;

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      status={
        statusWord === "Off" || statusWord === "Run out" ? (
          <StatusPill
            label={statusWord}
            tone={statusWord === "Off" ? "neutral" : "warning"}
          />
        ) : (
          <StatusPill status={statusWord} />
        )
      }
      onClose={onClose}
      closeLabel="Close coupon"
      recordId={mode === "edit" ? (form.id ?? "edit") : "new"}
      footer={
        readOnly ? undefined : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="coupon-editor-form"
              variant="primary"
              disabled={busy || !canSave}
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        )
      }
    >
      <form
        id="coupon-editor-form"
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!readOnly && canSave) onSave();
        }}
      >
        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}

        <DetailPanelSection title="Coupon">
          <FormField
            as="select"
            label="Brand"
            id="coupon-brand"
            value={form.offer_id}
            disabled={readOnly || busy}
            options={[{ value: "", label: "Pick a brand" }, ...brandOptions]}
            onChange={(e) => onChange({ ...form, offer_id: e.target.value })}
          />
          <FormField
            label="Name"
            id="coupon-name"
            value={form.name}
            disabled={readOnly || busy}
            onChange={(e) => onChange({ ...form, name: e.target.value })}
          />
          <FormField
            label="Code"
            id="coupon-code"
            mono
            value={form.code}
            disabled={readOnly || busy || form.code_enabled === false}
            help="Members copy this before they shop."
            onChange={(e) =>
              onChange({
                ...form,
                code: e.target.value,
                code_enabled: true,
              })
            }
          />
        </DetailPanelSection>

        <DetailPanelSection title="Discount">
          <FormField
            as="select"
            label="Discount type"
            id="coupon-discount-type"
            value={form.discount_type ?? ""}
            disabled={readOnly || busy}
            options={[
              { value: "", label: "Pick type" },
              { value: "percent", label: "Percent off" },
              { value: "cash", label: "Amount off" },
            ]}
            onChange={(e) =>
              onChange({
                ...form,
                discount_type:
                  e.target.value === "cash"
                    ? "cash"
                    : e.target.value === "percent"
                      ? "percent"
                      : undefined,
              })
            }
          />
          <FormField
            label={discountIsPercent ? "Percent" : "Amount"}
            id="coupon-discount"
            type="number"
            value={String(form.discount || "")}
            disabled={readOnly || busy}
            onChange={(e) =>
              onChange({
                ...form,
                discount: Number(e.target.value) || 0,
              })
            }
          />
          {!discountIsPercent ? (
            <FormField
              label="Currency"
              id="coupon-discount-currency"
              value={form.discount_currency ?? "THB"}
              disabled={readOnly || busy}
              onChange={(e) =>
                onChange({ ...form, discount_currency: e.target.value })
              }
            />
          ) : null}
          <FormField
            label="Max cap"
            id="coupon-max-cap"
            optional
            value={form.max_cap ?? ""}
            disabled={readOnly || busy}
            help="Leave empty for no max cap."
            onChange={(e) => {
              const value = e.target.value;
              onChange({
                ...form,
                max_cap: value,
                max_cap_enabled: Boolean(value.trim()),
                max_cap_currency: form.max_cap_currency || "THB",
              });
            }}
          />
          <FormField
            label="Minimum spend"
            id="coupon-min-spend"
            optional
            value={form.min_spend}
            disabled={readOnly || busy}
            help="Leave empty for no minimum spend."
            onChange={(e) => {
              const value = e.target.value;
              onChange({
                ...form,
                min_spend: value,
                min_spend_enabled: Boolean(value.trim()),
                min_spend_currency: form.min_spend_currency || "THB",
              });
            }}
          />
        </DetailPanelSection>

        <DetailPanelSection title="Limits">
          <FormField
            label="How many codes"
            id="coupon-codes"
            optional
            value={
              form.unlimited_amount_enabled
                ? ""
                : (form.available_code_amount ?? "")
            }
            disabled={readOnly || busy}
            help="Leave empty for no limit."
            onChange={(e) => {
              const value = e.target.value.trim();
              onChange({
                ...form,
                available_code_amount: value,
                unlimited_amount_enabled: !value,
              });
            }}
          />
          <FormField
            as="select"
            label="Uses per member"
            id="coupon-uses-per-member"
            value={
              form.one_time_use_enabled === false
                ? String(form.usage_per_user || "2")
                : "1"
            }
            disabled={readOnly || busy}
            options={[
              { value: "1", label: "1 use per member" },
              { value: "2", label: "2 uses per member" },
              { value: "3", label: "3 uses per member" },
              { value: "5", label: "5 uses per member" },
              { value: "10", label: "10 uses per member" },
            ]}
            onChange={(e) => {
              const value = e.target.value;
              onChange({
                ...form,
                one_time_use_enabled: value === "1",
                usage_per_user: value,
              });
            }}
          />
          <FormField
            as="select"
            label="Who can see it"
            id="coupon-audience"
            value={form.eligibility || "all_users"}
            disabled={readOnly || busy}
            options={[
              { value: "all_users", label: "For all" },
              { value: "new_users", label: "For new users" },
            ]}
            onChange={(e) => onChange({ ...form, eligibility: e.target.value })}
          />
        </DetailPanelSection>

        <DetailPanelSection title="Dates">
          <FormField
            label="Starts"
            id="coupon-start"
            type="date"
            optional
            value={form.start_date}
            disabled={readOnly || busy}
            help="Empty means live from save."
            onChange={(e) => onChange({ ...form, start_date: e.target.value })}
          />
          <FormField
            label="Ends"
            id="coupon-end"
            type="date"
            value={form.end_date}
            disabled={readOnly || busy}
            onChange={(e) => onChange({ ...form, end_date: e.target.value })}
          />
        </DetailPanelSection>
      </form>
    </DetailPanel>
  );
}
