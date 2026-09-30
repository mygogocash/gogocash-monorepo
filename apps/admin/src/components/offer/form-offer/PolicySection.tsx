import TextArea from "../../form/input/TextArea";
import SecondaryButton from "../../ui/button/SecondaryButton";
import { OfferPolicyModeSwitch } from "../OfferPolicyModeSwitch";
import Switch from "../../form/switch/Switch";
import {
  SAVE_ACTION_CLASS,
  CANCEL_ACTION_CLASS,
  FieldLabel,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
} from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

// Shared read-only preview box (heading + "Preview" badge + bordered box) so
// the Terms & Conditions and Note-to-users previews look identical.
const policyPreviewBox = (
  title: string,
  content: string,
  heightClass = "h-36",
) => (
  <div className="border-t border-gray-200 pt-3 dark:border-gray-600">
    <div className="mb-1.5 flex flex-wrap items-center gap-2">
      <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
        {title}
      </p>
      <span className="inline-flex items-center rounded-md bg-gray-500/10 px-1.5 py-0.5 text-[11px] font-medium text-gray-500 dark:text-gray-400">
        Preview
      </span>
    </div>
    <div
      className={`${heightClass} overflow-y-auto rounded-lg border border-gray-200 bg-white p-3 text-xs leading-relaxed whitespace-pre-line text-gray-600 dark:border-gray-800 dark:bg-white/[0.03] dark:text-gray-400`}
    >
      {content}
    </div>
  </div>
);

/** Terms & Conditions (template or custom writing) and the note to users. */
export function PolicySection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    form,
    setForm,
    pageLayout,
    offer,
    policyCategories,
    editingPolicy,
    savingPolicy,
    policySaveError,
    showNoteToUser,
    setShowNoteToUser,
    gogocashPolicyCategoryName,
    beginEditPolicy,
    changePolicyMode,
    changeTemplatePolicyCategory,
    changeActivePolicyTerms,
    cancelEditPolicy,
    savePolicyEdit,
    policiesList,
    policyMode,
    configuredTemplateTerms,
    effectiveTemplateTerms,
    policyPreviewText,
  } = model;
  return (
    <section
      id="offer-section-policy"
      className={sectionSurface(
        `space-y-3 rounded-xl border border-gray-200 bg-gray-50/80 p-4 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
          Terms &amp; conditions (policy)
        </h4>
        {!editingPolicy ? (
          canEdit ? (
            <SecondaryButton onClick={beginEditPolicy} disabled={!offer}>
              Edit
            </SecondaryButton>
          ) : null
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={cancelEditPolicy}
              disabled={savingPolicy}
              className={CANCEL_ACTION_CLASS}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void savePolicyEdit()}
              disabled={savingPolicy}
              className={SAVE_ACTION_CLASS}
            >
              {savingPolicy ? "Saving…" : "Save changes"}
            </button>
          </div>
        )}
      </div>

      {policySaveError && (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {policySaveError}
        </p>
      )}

      {!editingPolicy ? (
        <div className="space-y-3">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {form.policy_category_id === "custom"
              ? "Custom T&Cs for specific shop"
              : form.policy_category_id
                ? (policyCategories.find(
                    (c) => c._id === form.policy_category_id,
                  )?.name ?? form.policy_category_id)
                : `Automatic — follows the GoGoCash brand category (${gogocashPolicyCategoryName || "—"})`}
          </p>
          {policyPreviewBox("Terms & Conditions", policyPreviewText)}
          {form.note_to_user?.trim()
            ? policyPreviewBox("Note to users", form.note_to_user, "h-[88px]")
            : null}
        </div>
      ) : (
        <>
          <OfferPolicyModeSwitch
            aria-label="Policy authoring mode"
            templateLabel="Provided Template"
            customLabel="Custom Writing"
            mode={policyMode}
            onChange={changePolicyMode}
            disabled={savingPolicy}
          />

          {policyMode === "template" ? (
            <div className="space-y-3 border-t border-gray-200 pt-3 dark:border-gray-600">
              <FieldLabel
                label="Terms template"
                description="Pick a configured category policy and review its editable preview."
              />
              <select
                id="offer-policy-category"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                value={form.policy_category_id}
                onChange={(e) => changeTemplatePolicyCategory(e.target.value)}
              >
                <option value="">
                  Automatic — follows the GoGoCash brand category (
                  {gogocashPolicyCategoryName || "—"})
                </option>
                {policyCategories.map((cat) => {
                  const hasPolicy = Boolean(policiesList[cat._id]?.trim());
                  return (
                    <option key={cat._id} value={cat._id}>
                      {cat.name}
                      {hasPolicy ? " — T&C configured" : " — no T&C yet"}
                    </option>
                  );
                })}
              </select>

              {!configuredTemplateTerms ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                  No T&amp;C configured for this category yet — edit it under
                  Policy Management, or switch to Custom Writing.
                </p>
              ) : (
                <div>
                  <FieldLabel
                    label="Template preview (editable)"
                    description="This exact text is shown to users after you save."
                  />
                  <TextArea
                    rows={12}
                    value={effectiveTemplateTerms}
                    onChange={changeActivePolicyTerms}
                    disabled={savingPolicy}
                    className="h-36 resize-none overflow-y-auto !text-xs !leading-relaxed !text-gray-700 placeholder:text-gray-400 dark:!text-gray-300"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="border-t border-gray-200 pt-3 dark:border-gray-600">
              <FieldLabel
                label="Custom terms"
                description="Write the complete Terms & Conditions shown for this brand."
              />
              <TextArea
                rows={12}
                placeholder="Write the complete Terms & Conditions for this brand…"
                value={form.custom_terms}
                onChange={changeActivePolicyTerms}
                disabled={savingPolicy}
                className="h-36 resize-none overflow-y-auto !text-xs !leading-relaxed !text-gray-700 placeholder:text-gray-400 dark:!text-gray-300"
              />
            </div>
          )}
          <div className="border-t border-gray-200 pt-3 dark:border-gray-600">
            <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
              <Switch
                key={`${form.id}-policy-note`}
                label=""
                defaultChecked={showNoteToUser}
                onChange={(on) => {
                  setShowNoteToUser(on);
                  if (!on) setForm((prev) => ({ ...prev, note_to_user: "" }));
                }}
                disabled={savingPolicy}
              />
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                  Add note to users
                </p>
                <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                  Show a short message to customers alongside the T&amp;Cs for
                  this offer.
                </p>
              </div>
            </div>
            {showNoteToUser ? (
              <TextArea
                rows={3}
                placeholder="e.g. Bonus cashback until 31 Dec · new users only"
                value={form.note_to_user}
                onChange={(v) => setForm({ ...form, note_to_user: v })}
                disabled={savingPolicy}
                className="mt-2 min-h-[5.5rem] resize-y !text-xs !leading-relaxed !text-gray-700 placeholder:text-gray-400 dark:!text-gray-300"
              />
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
