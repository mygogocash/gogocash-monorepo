"use client";

/**
 * Add / Edit a search rule (#4222). DetailPanel at 440px (`roomy`).
 * Clash warning stays greyed with "Waiting on the server" until #4216.
 */

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";

import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";

import Button from "../ui/Button";
import ChipsInput from "../ui/ChipsInput";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import {
  TREATMENT_OPTIONS,
  clampWeight,
  type SearchRuleDraft,
} from "./searchRulesModel";

export type SearchRuleEditorProps = {
  open: boolean;
  mode: "add" | "edit";
  draft: SearchRuleDraft;
  canEdit: boolean;
  saving?: boolean;
  /** The list read failed. Save stays off so a second click cannot write the cached draft back. */
  readBlocked?: boolean;
  error?: string | null;
  onChange: (next: SearchRuleDraft) => void;
  onClose: () => void;
  onSave: () => void;
};

/**
 * Pick the brand (add only), words as chips, what happens, weight, On.
 */
export default function SearchRuleEditor({
  open,
  mode,
  draft,
  canEdit,
  saving = false,
  readBlocked = false,
  error = null,
  onChange,
  onClose,
  onSave,
}: SearchRuleEditorProps) {
  const [brandQuery, setBrandQuery] = useState("");
  const pickerActive = mode === "add" && brandQuery.trim().length > 0;
  const pickerQuery = useMemo(
    () => ({
      search: brandQuery.trim(),
      page: 1,
      limit: 12,
      country: "",
    }),
    [brandQuery],
  );
  const offersQ = useQuery({
    queryKey: offersListQueryKey(pickerQuery),
    queryFn: () => fetchOffersList(pickerQuery),
    enabled: open && pickerActive && canEdit,
  });

  if (!open) return null;

  const title = mode === "add" ? "Add a rule" : draft.offerName || "Edit rule";
  const canSave =
    canEdit &&
    !saving &&
    !readBlocked &&
    draft.offerId.trim().length > 0 &&
    draft.keywords.length > 0;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    onSave();
  }

  const offerChoices = (offersQ.data?.data ?? []).map((offer) => ({
    id: offer._id,
    label: (offer.offer_name_display || offer.offer_name || offer._id).trim(),
  }));

  return (
    <DetailPanel
      open={open}
      density="roomy"
      title={title}
      recordId={draft.id ?? undefined}
      onClose={onClose}
      closeLabel="Close rule"
      footer={
        canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              form="search-rule-editor-form"
              variant="primary"
              size="md"
              disabled={!canSave}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
          </div>
        ) : undefined
      }
    >
      <form
        id="search-rule-editor-form"
        className="flex flex-col gap-5"
        onSubmit={handleSubmit}
      >
        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}

        <DetailPanelSection title="Brand">
          {mode === "edit" || draft.offerId ? (
            <p className="text-ggc-body text-ggc-ink m-0 font-medium">
              {draft.offerName || draft.offerId}
            </p>
          ) : null}
          {mode === "add" && canEdit && !draft.offerId ? (
            <>
              <FormField
                label="Find a brand"
                value={brandQuery}
                placeholder="Name, partner or offer ID"
                onChange={(event) => setBrandQuery(event.target.value)}
              />
              {pickerActive ? (
                <ul
                  aria-label="Brand matches"
                  className="border-ggc-line m-0 flex list-none flex-col gap-1 border p-0"
                >
                  {offerChoices.length === 0 ? (
                    <li className="text-ggc-caption text-ggc-ink-muted px-3 py-2">
                      No brands match that search.
                    </li>
                  ) : (
                    offerChoices.map((offer) => (
                      <li key={offer.id} className="m-0">
                        <button
                          type="button"
                          className="font-ggc text-ggc-body text-ggc-ink hover:bg-ggc-subtle w-full px-3 py-2 text-left"
                          onClick={() => {
                            onChange({
                              ...draft,
                              offerId: offer.id,
                              offerName: offer.label,
                            });
                            setBrandQuery("");
                          }}
                        >
                          {offer.label}
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              ) : null}
            </>
          ) : null}
          {mode === "add" && draft.offerId && canEdit ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => onChange({ ...draft, offerId: "", offerName: "" })}
            >
              Change brand
            </Button>
          ) : null}
        </DetailPanelSection>

        <DetailPanelSection title="Words">
          <ChipsInput
            label="Search words"
            values={draft.keywords}
            placeholder="nike, รองเท้า"
            disabled={!canEdit}
            onChange={(keywords) => onChange({ ...draft, keywords })}
          />
        </DetailPanelSection>

        <DetailPanelSection title="What happens">
          <FormField
            as="select"
            label="What happens"
            options={TREATMENT_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            value={draft.treatment}
            disabled={!canEdit}
            onChange={(event) =>
              onChange({
                ...draft,
                treatment: event.target.value as SearchRuleDraft["treatment"],
              })
            }
          />
          {draft.treatment === "boost" ? (
            <FormField
              label="Weight"
              type="number"
              value={String(draft.weight)}
              disabled={!canEdit}
              help="1 to 10 — higher moves the brand further up."
              onChange={(event) =>
                onChange({
                  ...draft,
                  weight: clampWeight(Number(event.target.value)),
                })
              }
            />
          ) : null}
        </DetailPanelSection>

        <DetailPanelSection title="On">
          <label className="font-ggc text-ggc-body text-ggc-ink flex items-start gap-2">
            <input
              type="checkbox"
              className="accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
              checked={draft.isActive}
              disabled={!canEdit}
              aria-label="On"
              onChange={(event) =>
                onChange({ ...draft, isActive: event.target.checked })
              }
            />
            <span>Use this rule in member search</span>
          </label>
        </DetailPanelSection>

        <DetailPanelSection title="Words clash">
          <StateBlock variant="waiting">
            <div className="border-ggc-notice-line bg-ggc-notice text-ggc-notice-ink rounded-ggc-lg border px-3.5 py-2.5">
              When a word is used by another rule, Hidden wins. The amber box
              will name which rule wins once the server answers.
            </div>
          </StateBlock>
        </DetailPanelSection>
      </form>
    </DetailPanel>
  );
}
