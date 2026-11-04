"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { fetcher } from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  CUSTOM_POLICY_CATEGORY_ID,
  inferOfferPolicyMode,
} from "@/lib/offerPolicyMode";
import { offerToEditForm } from "@/lib/offerEditForm";
import type { Offer } from "@/types/api";
import type { ResCategoryList } from "@/types/category";

import FormField from "../../ui/FormField";
import KeyValueList from "../../ui/KeyValueList";
import { ErrorLine, SectionHead } from "../parts";
import { termsBody } from "./fields";
import { patchOffer } from "./patchOffer";
import SectionActions, { type SectionEdit } from "./SectionActions";

/** Terms members read. Called from ProgramPage. Saves policy category, custom terms and the note. */
export default function TermsSection({
  offer,
  edit,
}: {
  offer: Offer;
  edit: SectionEdit;
}) {
  const form = offerToEditForm(offer);
  const categories = useQuery<ResCategoryList[]>({
    queryKey: ["getCategory", "form-offer-policy"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 60_000,
    enabled: edit.open,
  });
  const names = (categories.data ?? [])
    .map((row) => ({ id: row._id, name: row.name.trim() }))
    .filter((row) => row.name);
  const [mode, setMode] = useState(() =>
    inferOfferPolicyMode(form.policy_category_id),
  );
  const [categoryId, setCategoryId] = useState(
    inferOfferPolicyMode(form.policy_category_id) === "template"
      ? (form.policy_category_id ?? "")
      : "",
  );
  const [terms, setTerms] = useState(form.custom_terms ?? "");
  const [noteOn, setNoteOn] = useState(Boolean(form.note_to_user?.trim()));
  const [note, setNote] = useState(form.note_to_user ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const categoryName =
    names.find((row) => row.id === (form.policy_category_id ?? ""))?.name ||
    offer.categories ||
    "The brand's category";

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await patchOffer(
        offer._id,
        termsBody({
          policyCategoryId:
            mode === "custom" ? CUSTOM_POLICY_CATEGORY_ID : categoryId,
          customTerms: terms,
          noteToUser: noteOn ? note.trim() : "",
        }),
      );
      edit.onSaved("Terms saved.");
    } catch (failure) {
      setError(getApiErrorMessage(failure, "The terms could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="program-terms-title"
    >
      <SectionHead
        id="program-terms-title"
        title="Terms and conditions"
        description="The terms members read on this program."
        actions={
          <SectionActions
            title="Terms and conditions"
            editing={edit.open}
            canEdit={edit.canEdit}
            blocked={edit.blocked}
            blockedReason={edit.blockedReason}
            saving={saving}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void save()}
          />
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Terms"
            as="select"
            value={mode}
            options={[
              { value: "template", label: "Category template" },
              { value: "custom", label: "Custom" },
            ]}
            onChange={(event) =>
              setMode(event.target.value === "custom" ? "custom" : "template")
            }
          />
          {mode === "template" ? (
            <FormField
              label="Category template"
              as="select"
              value={categoryId}
              options={[
                { value: "", label: "The brand's category" },
                ...names.map((row) => ({ value: row.id, label: row.name })),
              ]}
              onChange={(event) => setCategoryId(event.target.value)}
              help="The brand's category. Pick another to use its terms."
            />
          ) : null}
          <FormField
            label={mode === "custom" ? "Custom terms" : "Terms text"}
            as="textarea"
            rows={5}
            value={terms}
            onChange={(event) => setTerms(event.target.value)}
            help="Members see this text after you save."
          />
          <FormField
            label="Note to members"
            as="select"
            value={noteOn ? "on" : "off"}
            options={[
              { value: "off", label: "Off" },
              { value: "on", label: "On" },
            ]}
            onChange={(event) => setNoteOn(event.target.value === "on")}
          />
          {noteOn ? (
            <FormField
              label="Note"
              as="textarea"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          ) : null}
        </div>
      ) : (
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              items: [
                {
                  label: "Terms",
                  value:
                    inferOfferPolicyMode(form.policy_category_id) === "custom"
                      ? "Custom"
                      : "Category template",
                },
                { label: "Category template", value: categoryName },
                {
                  label: "Note to members",
                  value: form.note_to_user?.trim() || "None",
                  tone: form.note_to_user?.trim() ? undefined : "muted",
                },
              ],
            },
          ]}
        />
      )}
    </section>
  );
}
