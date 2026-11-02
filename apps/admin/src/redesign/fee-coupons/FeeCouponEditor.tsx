"use client";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";

import {
  formCanSave,
  randomFeeCouponCode,
  twelveFreeWithdrawalsForm,
  type FeeCouponForm,
} from "./feeCouponsModel";

export type FeeCouponEditorProps = {
  open: boolean;
  mode: "add" | "edit";
  form: FeeCouponForm;
  onChange: (next: FeeCouponForm) => void;
  onClose: () => void;
  onSave: () => void;
  busy?: boolean;
  readOnly?: boolean;
  error?: string | null;
  editingId: string | null;
  /** Super Admin: a waiver, a fixed amount, 100% and no limit (#5158). */
  mayManageElevated: boolean;
};

/**
 * Add / Edit fee coupon side panel (boards 1B + edit). Roomy 440px.
 * Keeps the coupon's own currency on edit — never force THB.
 */
export default function FeeCouponEditor({
  open,
  mode,
  form,
  onChange,
  onClose,
  onSave,
  busy = false,
  readOnly = false,
  error = null,
  editingId,
  mayManageElevated,
}: FeeCouponEditorProps) {
  const title =
    mode === "add" ? "Add a fee coupon" : form.name.trim() || "Edit fee coupon";
  const canSave = formCanSave(form, editingId, { mayManageElevated }) && !error;

  return (
    <DetailPanel
      open={open}
      onClose={onClose}
      title={title}
      density="roomy"
      footer={
        readOnly ? null : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!canSave || busy}
              onClick={onSave}
            >
              {busy ? "Saving…" : mode === "add" ? "Add" : "Save"}
            </Button>
          </div>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}

        {mode === "add" && !readOnly ? (
          <DetailPanelSection title="Code">
            <FormField
              as="select"
              label="How the code is made"
              value={form.codeSource}
              options={[
                { value: "generate", label: "Made by the system" },
                { value: "custom", label: "Typed" },
              ]}
              onChange={(event) => {
                const codeSource =
                  event.target.value === "custom" ? "custom" : "generate";
                onChange({
                  ...form,
                  codeSource,
                  code:
                    codeSource === "generate"
                      ? randomFeeCouponCode()
                      : form.code,
                });
              }}
            />
            <FormField
              label="Code"
              value={form.code}
              disabled={form.codeSource === "generate"}
              help={
                form.codeSource === "generate"
                  ? "Filled in when you add."
                  : "Letters and numbers only."
              }
              onChange={(event) =>
                onChange({ ...form, code: event.target.value.toUpperCase() })
              }
            />
            {mayManageElevated ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  onChange(twelveFreeWithdrawalsForm(randomFeeCouponCode()))
                }
              >
                12 free withdrawals
              </Button>
            ) : null}
          </DetailPanelSection>
        ) : (
          <FormField label="Code" value={form.code} disabled />
        )}

        <FormField
          label="Name"
          value={form.name}
          disabled={readOnly}
          onChange={(event) => onChange({ ...form, name: event.target.value })}
        />

        <DetailPanelSection title="What it takes off">
          <FormField
            as="select"
            label="Takes off"
            value={form.discount_mode}
            disabled={readOnly}
            options={
              mayManageElevated
                ? [
                    { value: "waive", label: "Full fee waiver" },
                    { value: "percent", label: "% off the fee" },
                    {
                      value: "fixed",
                      label: `${form.currency || "THB"} off the fee`,
                    },
                  ]
                : [{ value: "percent", label: "% off the fee" }]
            }
            help={
              mayManageElevated
                ? undefined
                : "A full waiver, a fixed amount, 100% or no limit needs a Super Admin."
            }
            onChange={(event) =>
              onChange({
                ...form,
                discount_mode: event.target
                  .value as FeeCouponForm["discount_mode"],
              })
            }
          />
          {form.discount_mode !== "waive" ? (
            <FormField
              label={form.discount_mode === "percent" ? "Percent" : "Amount"}
              inputMode="decimal"
              value={form.discount_value}
              disabled={readOnly}
              onChange={(event) =>
                onChange({ ...form, discount_value: event.target.value })
              }
            />
          ) : null}
          {mode === "edit" ? (
            <FormField
              label="Currency"
              value={form.currency}
              disabled
              help="Kept from this coupon. Not changed on save."
            />
          ) : null}
        </DetailPanelSection>

        <FormField
          label="Uses per member"
          inputMode="numeric"
          value={form.usage_per_user}
          disabled={readOnly}
          onChange={(event) =>
            onChange({ ...form, usage_per_user: event.target.value })
          }
        />

        <div className="grid gap-3 md:grid-cols-2">
          <FormField
            label="Starts"
            type="date"
            value={form.start_at}
            disabled={readOnly}
            onChange={(event) =>
              onChange({ ...form, start_at: event.target.value })
            }
          />
          <FormField
            label="Ends"
            type="date"
            value={form.end_at}
            disabled={readOnly}
            onChange={(event) =>
              onChange({ ...form, end_at: event.target.value })
            }
          />
        </div>

        {mayManageElevated ? (
          <label className="text-ggc-body text-ggc-ink flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.unlimited_quantity}
              disabled={readOnly}
              onChange={(event) =>
                onChange({
                  ...form,
                  unlimited_quantity: event.target.checked,
                })
              }
            />
            No limit on how many times it can be used in total
          </label>
        ) : null}
        {!form.unlimited_quantity ? (
          <FormField
            label="Total uses"
            inputMode="numeric"
            value={form.quantity}
            disabled={readOnly}
            onChange={(event) =>
              onChange({ ...form, quantity: event.target.value })
            }
          />
        ) : null}

        {mode === "edit" ? (
          <label className="text-ggc-body text-ggc-ink flex items-center gap-2">
            <input
              type="checkbox"
              checked={!form.disabled}
              disabled={readOnly}
              onChange={(event) =>
                onChange({ ...form, disabled: !event.target.checked })
              }
            />
            On
          </label>
        ) : null}
      </div>
    </DetailPanel>
  );
}
