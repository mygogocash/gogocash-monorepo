"use client";

import { useId, type FormEvent } from "react";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  membersSeeIt,
  shopDateFact,
  shopStatusWord,
  type ShopDraft,
} from "./shopModel";

export type StoreShopsPanelProps = {
  open: boolean;
  mode: "make" | "edit";
  draft: ShopDraft;
  /** Brand options for Make a shop. Ignored in edit mode. */
  brandOptions: ReadonlyArray<{ value: string; label: string }>;
  onChange: (next: ShopDraft) => void;
  onClose: () => void;
  onSave: () => void;
  busy?: boolean;
  readOnly?: boolean;
  /** Server or client refusal shown above Save. */
  error?: string | null;
  /**
   * When true, the as-you-type check stays greyed. #4255 turns this off.
   */
  linkNameCheckWaiting?: boolean;
  /** Live check line under the link name (free / taken / empty). */
  linkNameCheckMessage?: string | null;
};

/**
 * Make / Edit side panel for Store shops (boards 1B, 1C, 1E). Roomy 440px.
 */
export default function StoreShopsPanel({
  open,
  mode,
  draft,
  brandOptions,
  onChange,
  onClose,
  onSave,
  busy = false,
  readOnly = false,
  error = null,
  linkNameCheckWaiting = true,
  linkNameCheckMessage = null,
}: StoreShopsPanelProps) {
  const shownId = useId();
  const title =
    mode === "make"
      ? "Make a shop"
      : draft.brand_name.trim() || "A shop on edit mode";
  const visibility = membersSeeIt(draft.shown);
  const statusWord = shopStatusWord(draft.shown ? "published" : "draft");
  const canSave =
    Boolean(draft.brand_id.trim()) && Boolean(draft.link_name.trim());

  const linkNameField = (
    <FormField
      label="Link name"
      value={draft.link_name}
      disabled={readOnly || busy}
      help="The shop name in the store link."
      onChange={(event) =>
        onChange({ ...draft, link_name: event.target.value })
      }
    />
  );

  return (
    <DetailPanel
      open={open}
      title={title}
      density="roomy"
      status={<StatusPill status={statusWord} />}
      onClose={onClose}
      closeLabel="Close shop"
      recordId={mode === "edit" ? draft.link_name || draft.brand_id : "new"}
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
              form="store-shop-form"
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
        id="store-shop-form"
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!readOnly) onSave();
        }}
      >
        <DetailPanelSection title="Shop">
          <div className="flex flex-col gap-3">
            {mode === "make" ? (
              <FormField
                as="select"
                label="Brand"
                options={[
                  { value: "", label: "Select brand…" },
                  ...brandOptions,
                ]}
                value={draft.brand_id}
                disabled={readOnly || busy}
                onChange={(event) => {
                  const brandId = event.target.value;
                  const picked = brandOptions.find(
                    (row) => row.value === brandId,
                  );
                  onChange({
                    ...draft,
                    brand_id: brandId,
                    brand_name: picked?.label ?? "",
                  });
                }}
              />
            ) : (
              <>
                <FormField
                  label="Brand"
                  value={draft.brand_name}
                  disabled
                  help="Brand stays as a fact on edit."
                />
                <p className="text-ggc-caption text-ggc-ink-muted m-0">
                  Last saved {shopDateFact(draft.updated_at)}
                </p>
              </>
            )}

            {linkNameField}

            {linkNameCheckWaiting ? (
              <StateBlock variant="waiting">
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  Checking if this link name is free
                </p>
              </StateBlock>
            ) : linkNameCheckMessage ? (
              <p className="text-ggc-caption text-ggc-ink-muted m-0">
                {linkNameCheckMessage}
              </p>
            ) : null}

            <FormField
              label="Help email"
              optional
              type="email"
              value={draft.help_email}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, help_email: event.target.value })
              }
            />
            <FormField
              label="Help link"
              optional
              type="url"
              value={draft.help_link}
              disabled={readOnly || busy}
              onChange={(event) =>
                onChange({ ...draft, help_link: event.target.value })
              }
            />

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                id={shownId}
                role="switch"
                aria-checked={draft.shown}
                aria-label="Shown to members"
                disabled={readOnly || busy}
                onClick={() => onChange({ ...draft, shown: !draft.shown })}
                className={`rounded-ggc-pill focus-visible:outline-ggc-focus relative inline-flex h-6 w-10 items-center border-0 p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${
                  draft.shown ? "bg-ggc-accent" : "bg-ggc-line-strong"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 ${
                    draft.shown ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
              <label
                htmlFor={shownId}
                className="font-ggc text-ggc-body text-ggc-ink"
              >
                Shown to members
              </label>
              <StatusPill
                label={visibility.label}
                tone={visibility.tone}
                slim
              />
            </div>
          </div>
        </DetailPanelSection>

        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}
      </form>
    </DetailPanel>
  );
}
