"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  decideHeldConversion,
  formatAmounts,
  listHeldConversions,
  previewHeldConversion,
  type EvidenceBucket,
  type HeldConversionList,
  type HeldConversionPreview,
  type HeldReason,
  type HeldReleaseRefusal,
  type Preview,
} from "@/lib/api/moneyOperationsApi";
import ConfirmMoneyOperation from "./ConfirmMoneyOperation";

const EVIDENCE_LABEL: Record<EvidenceBucket, string> = {
  same_offer: "Clicked this shop",
  same_brand_other_offer: "Clicked another link of this brand",
  other_brand_only: "Clicked other brands only",
  no_deeplink: "No recorded click",
  no_user: "No member on the row",
};

const STATUS_LABEL: Record<string, string> = {
  approved: "Approved (withdrawable at once)",
  pending: "Pending",
};

/** Why each row is held. The two SEC-9 holds have no owner ruling yet. */
const REASON_LABEL: Record<HeldReason, string> = {
  unmatched_attribution: "No recorded click for the member",
  predates_mint: "Order dated before the member's first link",
  unconfirmed_first_approval: "Approved on first sight, not yet confirmed",
};

const REFUSAL_LABEL: Record<HeldReleaseRefusal, string> = {
  already_released: "Already released",
  not_quarantined: "No longer held",
  fx_pending: "Waiting for an exchange rate",
  wrong_flag_reason: "This hold cannot be released here",
  original_status_missing: "No original status was kept",
  original_status_not_releasable: "The network rejected it",
  integrity_hold: "Failed the integrity check",
  programme_hold: "Partner does not allow cashback",
  refused_earlier: "An earlier release was refused",
  // #5185 (founder decision, 7 Nov 2026): Release waits for a re-read.
  click_proof_unread:
    "Click proof could not be read. Try again before releasing",
};

function reasonLabel(reason: string | null): string {
  return (
    (reason ? REASON_LABEL[reason as HeldReason] : undefined) ??
    reason ??
    "Unknown"
  );
}

function refusalLabel(refusal: HeldReleaseRefusal | null): string {
  return refusal ? (REFUSAL_LABEL[refusal] ?? refusal) : "Cannot release";
}

/** A refused Keep's code (#5218): the server refuses a second Keep. */
const KEEP_REFUSAL_LABEL: Record<string, string> = {
  // #5218 round 3 (founder option B): a second Keep changes only the note.
  already_kept: "The note is the same as the one already saved",
  note_changed: "The note changed after you opened it. Open it again",
  kept_since_preview:
    "Another admin kept it after you opened it. Open it again",
  not_an_open_hold: "No longer an open hold",
};

/**
 * Admin → Conversions → Held (#2889). Conversions held for a reason the
 * reviewed release accepts: a missing click record (`unmatched_attribution`)
 * and the two SEC-9 postback checks (`predates_mint`,
 * `unconfirmed_first_approval`), with the click evidence behind each.
 * Release restores the status the network originally reported, through the
 * same reviewed-release path as the conversion table (#1874), with the same
 * refusals: a row waiting for an exchange rate is never releasable. Keep
 * records the decision and moves nothing. Both are previewed, confirmed with
 * a reason, and logged.
 */
export default function HeldConversionsPanel() {
  const { can, isHq } = usePermissions();
  const canDecide = isHq && can("conversion:manage");
  const listQuery = useQuery<HeldConversionList>({
    queryKey: ["money-operations", "held-conversions"],
    queryFn: listHeldConversions,
  });
  const list = listQuery.data ?? null;
  const loadError = listQuery.error
    ? getApiErrorMessage(listQuery.error, "Couldn't load held conversions.")
    : null;
  const load = () => listQuery.refetch();
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview<HeldConversionPreview> | null>(
    null,
  );
  const [previewError, setPreviewError] = useState<string | null>(null);
  // #5218 r2 (L5): Keep is preselected only while the server allows it;
  // otherwise nothing is, and Release is only ever the admin's own pick.
  const [decision, setDecision] = useState<"release" | "keep" | null>(null);

  async function openPreview(conversionId: string) {
    setSelected(conversionId);
    setPreview(null);
    setPreviewError(null);
    setDecision(null);
    try {
      const next = await previewHeldConversion(conversionId);
      setPreview(next);
      // #5218 round 3: on a kept row Keep is Update note, never preselected.
      setDecision(
        next.summary.keep.possible && next.summary.keep.note_only !== true
          ? "keep"
          : null,
      );
    } catch (error) {
      setPreviewError(
        getApiErrorMessage(error, "Couldn't preview this conversion."),
      );
    }
  }

  const summary = preview?.summary;
  // #5218 round 3 (founder option B): on a kept row Keep changes the note only.
  const noteOnly = summary?.keep.note_only === true;
  const currentNote = summary?.keep.current_note?.trim() ?? "";
  const releaseLabel = summary?.release.restores_to
    ? `Release → ${STATUS_LABEL[summary.release.restores_to] ?? summary.release.restores_to}`
    : "Release";

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          Held by one of our own checks: no matching click was recorded for the
          member, the order is dated before the member&apos;s first link, or
          Involve reported it approved the first time we saw it. Release only
          when you have other evidence the purchase is real and theirs.
        </p>
        <p className="mt-2 text-gray-600 dark:text-gray-400">
          No rule decides the last two yet. Check the order with the partner
          before releasing one.
        </p>
        {list ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {list.total} held{list.truncated ? " (first 500 shown)" : ""} ·
            payout {formatAmounts(list.payout_by_currency)}
            {Object.entries(list.by_reason ?? {})
              .filter(([, count]) => count > 0)
              .map(([reason, count]) => ` · ${reasonLabel(reason)}: ${count}`)
              .join("")}
          </p>
        ) : null}
      </div>

      {loadError ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {loadError}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void load()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!list && !loadError ? (
        <p className="text-head-md-desc text-gray-600">
          Loading held conversions…
        </p>
      ) : null}
      {list && list.rows.length === 0 ? (
        <p className="text-head-md-desc text-gray-600">
          No conversions are held right now.
        </p>
      ) : null}

      {list && list.rows.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="text-head-md-desc min-w-full text-left">
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Conversion</th>
                <th className="px-3 py-2">Shop</th>
                <th className="px-3 py-2">Payout</th>
                <th className="px-3 py-2">Held for</th>
                <th className="px-3 py-2">Evidence</th>
                <th className="px-3 py-2">If released</th>
                <th className="px-3 py-2">Decision so far</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => {
                const id = String(row.conversion_id);
                return (
                  <tr
                    key={id}
                    className={`border-t border-gray-100 dark:border-gray-800 ${selected === id ? "bg-brand-50 dark:bg-brand-500/10" : ""}`}
                  >
                    <td className="px-3 py-2 font-mono">{id}</td>
                    <td className="px-3 py-2">
                      {row.offer_name ?? row.offer_id ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      {row.payout ?? "—"} {row.currency ?? ""}
                    </td>
                    <td className="px-3 py-2">
                      {reasonLabel(row.flag_reason)}
                    </td>
                    <td className="px-3 py-2">
                      {EVIDENCE_LABEL[row.evidence]}
                    </td>
                    <td className="px-3 py-2">
                      {row.release.possible
                        ? (STATUS_LABEL[row.release.restores_to ?? ""] ??
                          row.release.restores_to)
                        : `Cannot release: ${refusalLabel(row.release.refusal)}`}
                    </td>
                    <td className="px-3 py-2">
                      {row.kept ? `Kept by ${row.kept.by ?? "an admin"}` : "—"}
                    </td>
                    <td className="px-3 py-2">
                      {canDecide ? (
                        <button
                          type="button"
                          onClick={() => void openPreview(id)}
                          className="text-head-sm-desc rounded-lg border border-gray-300 px-2 py-1 dark:border-gray-600"
                        >
                          Review
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {selected ? (
        <section
          aria-label={`Decision for conversion ${selected}`}
          className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
        >
          <h3 className="text-head-md font-semibold text-gray-800 dark:text-white">
            Conversion {selected}
          </h3>
          {previewError ? (
            <p className="text-head-md-desc text-red-600" role="alert">
              {previewError}
            </p>
          ) : null}
          {!summary && !previewError ? (
            <p className="text-head-md-desc text-gray-600">Loading preview…</p>
          ) : null}
          {summary ? (
            <>
              <dl className="text-head-md-desc grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <dt className="text-gray-600">Payout</dt>
                  <dd>
                    {summary.payout ?? "—"} {summary.currency ?? ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-gray-600">Held for</dt>
                  <dd>{reasonLabel(summary.flag_reason)}</dd>
                </div>
                <div>
                  <dt className="text-gray-600">Evidence</dt>
                  <dd>{EVIDENCE_LABEL[summary.evidence]}</dd>
                </div>
                <div>
                  <dt className="text-gray-600">Release would set status to</dt>
                  <dd>
                    {summary.release.possible ? (
                      (STATUS_LABEL[summary.release.restores_to ?? ""] ??
                      summary.release.restores_to)
                    ) : (
                      <span>{`Not possible: ${refusalLabel(summary.release.refusal)}`}</span>
                    )}
                    {summary.release.refusal === "click_proof_unread" ? (
                      // #5185 (founder decision, 7 Nov 2026): the server could
                      // not read the click proof; Release waits for a preview
                      // that reads it.
                      <>
                        {" "}
                        <button
                          type="button"
                          className="underline"
                          onClick={() => void openPreview(selected)}
                        >
                          Try again
                        </button>
                      </>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-gray-600">
                    {noteOnly ? "Update note" : "Keep"}
                  </dt>
                  <dd>{summary.keep.effect}</dd>
                </div>
                {noteOnly ? (
                  <div>
                    <dt className="text-gray-600">Current note</dt>
                    <dd>{currentNote || "None on file"}</dd>
                  </div>
                ) : null}
              </dl>
              <fieldset className="text-head-md-desc flex gap-4">
                <legend className="sr-only">Decision</legend>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="held-decision"
                    checked={decision === "keep"}
                    onChange={() => setDecision("keep")}
                    disabled={!summary.keep.possible}
                  />
                  {noteOnly ? "Update note" : "Keep on hold"}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="held-decision"
                    checked={decision === "release"}
                    onChange={() => setDecision("release")}
                    disabled={!summary.release.possible}
                  />
                  Release
                </label>
              </fieldset>
              <ConfirmMoneyOperation
                // A change of decision starts a new confirm: an empty reason,
                // a fresh tick and a new request id (#5218 round 3).
                key={decision ?? "none"}
                previewToken={preview?.preview_token}
                tone={decision === "release" ? "danger" : "neutral"}
                confirmLabel={
                  decision === "release"
                    ? releaseLabel
                    : decision === "keep"
                      ? noteOnly
                        ? "Update note"
                        : "Keep on hold"
                      : "Choose a decision"
                }
                effect={
                  decision === "release"
                    ? `Releases this conversion to ${summary.release.restores_to ?? "its original status"}. An approved conversion is withdrawable by the member at once.`
                    : decision === "keep"
                      ? noteOnly
                        ? summary.keep.effect
                        : "Records that you reviewed this conversion and keep it held. No money moves."
                      : "Choose a decision above."
                }
                disabled={
                  decision === null ||
                  (decision === "release"
                    ? !summary.release.possible
                    : !summary.keep.possible)
                }
                disabledReason={
                  decision === "release"
                    ? `Release is not possible: ${refusalLabel(summary.release.refusal)}.`
                    : decision === null && summary.keep.possible
                      ? "Choose a decision above."
                      : summary.keep.refusal === "already_kept"
                        ? "This conversion is already kept on hold."
                        : "This conversion is no longer an open hold."
                }
                reasonProblem={
                  decision === "keep" && noteOnly
                    ? (typed) =>
                        typed === currentNote
                          ? "Type a note that differs from the current one."
                          : null
                    : undefined
                }
                onConfirm={(fields) =>
                  decision
                    ? decideHeldConversion({
                        ...fields,
                        conversion_id: selected,
                        decision,
                      })
                    : Promise.reject(new Error("Choose a decision first."))
                }
                onDone={(result) => {
                  if (result.operation_status === "completed") {
                    toast.success(
                      decision === "release"
                        ? "Released. The change is in the activity log."
                        : result.note_updated === true
                          ? "Note updated. The hold and the money did not change. The change is in the activity log."
                          : "Kept on hold. The decision is in the activity log.",
                    );
                  } else {
                    const refusal = String(
                      result.reason ?? result.refusal ?? "refused",
                    );
                    toast.error(
                      `Not applied: ${REFUSAL_LABEL[refusal as HeldReleaseRefusal] ?? KEEP_REFUSAL_LABEL[refusal] ?? refusal}`,
                    );
                  }
                  setSelected(null);
                  setPreview(null);
                  void load();
                }}
              />
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
