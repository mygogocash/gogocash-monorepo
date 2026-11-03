"use client";

import React, { useEffect, useId, useMemo, useState } from "react";
import toast from "react-hot-toast";

import Label from "@/components/form/Label";
import TextArea from "@/components/form/input/TextArea";
import apiClient from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import {
  REFERRAL_COPY_ROWS,
  REFERRAL_SHIPPED_COPY,
  checkReferralCopyDraft,
  previewReferralCard,
  type ReferralCopyDraft,
  type ReferralCopyField,
} from "@/lib/referralProgrammeCopy";

/**
 * The referral offer in one place: the percentage, the words that describe it,
 * and the rules that are still set in code.
 *
 * The preview is not decoration. Every field on this page is quoted to members
 * as the terms of a payout, and an operator editing eight boxes has no other
 * way to see the sentence a member will actually read — numbers filled, in
 * their own language. Without it this is a form for writing copy blind.
 *
 * Empty boxes are not blank lines. Clearing a field restores the sentence that
 * ships in the app, which is why every placeholder shows that sentence and the
 * preview marks the lines still coming from it.
 */

/** Read-only, and shown anyway: an operator setting the words has to see these. */
const FIXED_RULES = [
  {
    label: "Paid on a friend's first",
    value: "10 approved purchases",
    where: "Set in the payout engine. Changing it needs a release.",
  },
  {
    label: "Quest purchase window",
    value: "90 days from signing up",
    where: "Set in the quest task engine. Changing it needs a release.",
  },
  {
    label: "Referral bonus",
    value: "On or off for new sign-ups",
    where:
      "The Referral bonus switch on the Referral page. Friends who already signed up keep the setting they joined under.",
  },
] as const;

interface ProgrammeResponse {
  referral_bonus_percent?: number;
  copy?: ReferralCopyDraft;
}

const FRIEND_PURCHASE_LIMIT = 10;

/** Beside the greyed Save, for an admin who may manage fees but is not head office (#5367). */
const HEAD_OFFICE_NOTE =
  "The referral card wording is set by head office for every country, so it is read only here.";

export default function ReferralProgrammeForm() {
  const { can, canChangeGlobalSetting } = usePermissions();
  const roleCanManage = can("fee:manage");
  // #5326 and #5367: the card is one offer for every country, so only head
  // office changes its wording, and the API refuses anyone else (403
  // GLOBAL_SETTING_COUNTRY_SCOPED).
  const canManage = roleCanManage && canChangeGlobalSetting;
  const headOfficeNoteId = useId();

  const [draft, setDraft] = useState<ReferralCopyDraft>({});
  const [saved, setSaved] = useState<ReferralCopyDraft>({});
  const [percent, setPercent] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<"en" | "th">("en");

  // Same shape as FeeForm's load: the work happens inside the effect and a
  // cancelled flag stops a late response writing into an unmounted page.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiClient.get<ProgrammeResponse>(
          "/point/admin-referral-programme",
        );
        if (cancelled) return;
        const copy = res?.copy ?? {};
        setDraft(copy);
        setSaved(copy);
        setPercent(
          typeof res?.referral_bonus_percent === "number"
            ? res.referral_bonus_percent
            : null,
        );
      } catch (error) {
        if (cancelled) return;
        devError("referral programme load failed", error);
        toast.error(getApiErrorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const problems = useMemo(() => checkReferralCopyDraft(draft), [draft]);
  const problemCount = Object.keys(problems).length;

  const dirty = useMemo(
    () =>
      REFERRAL_COPY_ROWS.some((row) =>
        [row.en, row.th].some(
          (field) =>
            (draft[field] ?? "").trim() !== (saved[field] ?? "").trim(),
        ),
      ),
    [draft, saved],
  );

  const card = useMemo(
    () =>
      previewReferralCard(draft, preview, {
        // The live rate, so the preview is never friendlier than the payout.
        percent: percent ?? 0,
        limit: FRIEND_PURCHASE_LIMIT,
      }),
    [draft, preview, percent],
  );

  const set = (field: ReferralCopyField, value: string) =>
    setDraft((current) => ({ ...current, [field]: value }));

  const save = async () => {
    if (problemCount > 0 || !canManage) return;
    setSaving(true);
    try {
      // Every box, every time. The API judges the record the save would leave
      // behind, and sending only what changed is what makes a half-translated
      // card possible in the first place.
      const body: ReferralCopyDraft = {};
      for (const row of REFERRAL_COPY_ROWS) {
        body[row.en] = (draft[row.en] ?? "").trim();
        body[row.th] = (draft[row.th] ?? "").trim();
      }
      const res = await apiClient.saveReferralProgramme<ProgrammeResponse>(
        body as Record<string, string>,
      );
      const copy = res?.copy ?? body;
      setDraft(copy);
      setSaved(copy);
      toast.success("Referral card wording saved.");
    } catch (error) {
      devError("referral programme save failed", error);
      toast.error(getApiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-page-desc text-gray-600 dark:text-gray-400">
          Loading the referral programme…
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h2 className="text-head-lg text-gray-800 dark:text-white/90">
          The offer, as members read it
        </h2>
        <p className="text-head-lg-desc mt-1 text-gray-600 dark:text-gray-400">
          Everything on this page is quoted to members word for word on the
          referral screen.
        </p>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-800">
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              The inviter&apos;s share
            </p>
            <p className="text-head-lg mt-1 text-gray-800 dark:text-white/90">
              {percent === null ? "—" : `${percent}%`}
            </p>
            <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
              Of the cashback their friend actually receives. Set in Fee
              Structure.
            </p>
          </div>
          {FIXED_RULES.map((rule) => (
            <div
              key={rule.label}
              className="rounded-xl border border-gray-200 p-4 dark:border-gray-800"
            >
              <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                {rule.label}
              </p>
              <p className="text-head-md mt-1 text-gray-800 dark:text-white/90">
                {rule.value}
              </p>
              <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                {rule.where}
              </p>
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <h2 className="text-head-lg text-gray-800 dark:text-white/90">
            The wording
          </h2>
          <p className="text-head-lg-desc mt-1 text-gray-600 dark:text-gray-400">
            Leave a box empty to keep the sentence the app already ships — shown
            in grey inside each field.
          </p>

          <div className="mt-6 space-y-8">
            {REFERRAL_COPY_ROWS.map((row) => (
              <div key={row.en}>
                <Label>{row.label}</Label>
                <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
                  {row.hint}
                  {row.slot ? (
                    <>
                      {" "}
                      Keep <code>{`{${row.slot}}`}</code> where the number
                      belongs — it is filled in from what the engine will pay.
                    </>
                  ) : null}
                </p>

                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  {(["en", "th"] as const).map((lang) => {
                    const field = row[lang];
                    const problem = problems[field];
                    return (
                      <div key={field}>
                        <p className="text-head-sm-desc mb-1 text-gray-600 dark:text-gray-400">
                          {lang === "en" ? "English" : "ไทย · Thai"}
                        </p>
                        <TextArea
                          disabled={!canManage}
                          error={Boolean(problem)}
                          onChange={(value) => set(field, value)}
                          placeholder={REFERRAL_SHIPPED_COPY[field]}
                          rows={row.lines}
                          value={draft[field] ?? ""}
                        />
                        {problem ? (
                          <p className="text-head-sm-desc mt-1 text-red-600 dark:text-red-500">
                            {problem}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-4">
            <button
              aria-describedby={
                roleCanManage && !canChangeGlobalSetting
                  ? headOfficeNoteId
                  : undefined
              }
              className="bg-brand-500 text-head-sm hover:bg-brand-600 rounded-lg px-5 py-3 text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canManage || saving || problemCount > 0 || !dirty}
              onClick={() => void save()}
              type="button"
            >
              {saving ? "Saving…" : "Save wording"}
            </button>
            {problemCount > 0 ? (
              <p className="text-head-sm text-red-600 dark:text-red-500">
                {problemCount === 1
                  ? "One line still needs fixing."
                  : `${problemCount} lines still need fixing.`}
              </p>
            ) : null}
            {!roleCanManage ? (
              <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                You can read this page, but changing what members are promised
                needs the fee:manage permission.
              </p>
            ) : !canChangeGlobalSetting ? (
              <p
                id={headOfficeNoteId}
                className="text-head-sm-desc text-gray-600 dark:text-gray-400"
              >
                {HEAD_OFFICE_NOTE}
              </p>
            ) : null}
          </div>
        </section>

        <section className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <h2 className="text-head-lg text-gray-800 dark:text-white/90">
            What a member sees
          </h2>
          <div className="mt-3 inline-flex rounded-lg border border-gray-200 p-1 dark:border-gray-800">
            {(["en", "th"] as const).map((lang) => (
              <button
                aria-pressed={preview === lang}
                className={`text-head-sm rounded-md px-3 py-1.5 transition-colors ${
                  preview === lang
                    ? "bg-brand-500 text-white"
                    : "text-gray-600 dark:text-gray-400"
                }`}
                key={lang}
                onClick={() => setPreview(lang)}
                type="button"
              >
                {lang === "en" ? "English" : "ไทย"}
              </button>
            ))}
          </div>

          {/* The card's own shape, at the app's proportions — the number leading
              the row, the sentence beside it, the rest behind View more. */}
          <div className="bg-success-600 mt-4 rounded-2xl p-4">
            <div className="rounded-xl bg-gray-900 p-4">
              <div className="flex items-baseline gap-3">
                <span className="text-hero text-success-600">{card.value}</span>
                <span className="text-head-sm text-white">{card.lead}</span>
              </div>
              <hr className="my-3 border-gray-800" />
              <p className="text-head-sm text-white">{card.body}</p>
              <p className="text-head-sm-desc mt-2 text-gray-400">
                {card.fine}
              </p>
              <p className="text-head-sm-desc mt-3 text-gray-400">{card.tag}</p>
            </div>
          </div>

          <p className="text-head-sm-desc mt-3 text-gray-600 dark:text-gray-400">
            {[
              card.tagIsShipped,
              card.leadIsShipped,
              card.bodyIsShipped,
              card.fineIsShipped,
            ].every(Boolean)
              ? "Every line here is the app's own copy. Nothing has been overridden."
              : "Lines you have written are shown above; the rest are the app's own copy."}
          </p>
          {percent === null ? (
            <p className="text-head-sm-desc mt-2 text-red-600 dark:text-red-500">
              The percentage could not be read from Fee Structure, so the
              preview cannot show the real figure.
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}
