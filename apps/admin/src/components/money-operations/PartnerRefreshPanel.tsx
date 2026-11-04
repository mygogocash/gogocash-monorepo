"use client";

import { FormEvent, useId, useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  applyPartnerRefresh,
  describeRefreshResult,
  formatAmounts,
  previewPartnerRefresh,
  type PartnerRefreshResult,
  type PartnerRefreshSummary,
  type Preview,
} from "@/lib/api/moneyOperationsApi";
import ConfirmMoneyOperation from "./ConfirmMoneyOperation";

function currentMonth(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Admin → Conversions → Refresh from partner (#2889). Re-reads the statuses
 * Involve reports for one month. The preview reads Involve and changes
 * nothing; applying runs the same bounded re-read as the nightly cron
 * (#3098): statuses only move forward, and in a month older than four months
 * only rows still open are touched.
 */
export default function PartnerRefreshPanel() {
  const { apiRole, isHq, can } = usePermissions();
  const canPreview = isHq && can("conversion:manage");
  const canApply = isHq && apiRole === "superadmin";
  const monthId = useId();
  const [cohort, setCohort] = useState(currentMonth());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview<PartnerRefreshSummary> | null>(
    null,
  );

  async function runPreview(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      setPreview(await previewPartnerRefresh(cohort));
    } catch (err) {
      setError(
        getApiErrorMessage(err, "Couldn't read Involve for that month."),
      );
    } finally {
      setBusy(false);
    }
  }

  const summary = preview?.summary;

  if (!canPreview) {
    return (
      <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
        Refreshing from the partner needs HQ access and permission to manage
        conversions.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={runPreview}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
      >
        <div>
          <label
            htmlFor={monthId}
            className="text-head-sm mb-1 block font-medium text-gray-800 dark:text-gray-300"
          >
            Month
          </label>
          <input
            id={monthId}
            type="month"
            value={cohort}
            max={currentMonth()}
            onChange={(e) => setCohort(e.target.value)}
            required
            className="text-head-md-desc rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !cohort}
          className="bg-brand-500 hover:bg-brand-600 text-head-sm rounded-lg px-4 py-2 font-medium text-white disabled:opacity-50"
        >
          {busy ? "Reading Involve…" : "Preview changes"}
        </button>
        <p className="text-head-sm-desc w-full text-gray-600">
          The preview only reads. Brand-level refresh is not available yet; this
          covers every Involve conversion in the month.
        </p>
      </form>

      {error ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {error}
        </p>
      ) : null}

      {summary ? (
        <section
          aria-label={`Preview for ${summary.cohort}`}
          className="text-head-md-desc space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
        >
          <h3 className="text-head-md font-semibold text-gray-800 dark:text-white">
            {summary.cohort}: what Involve reports now
          </h3>
          <ul className="space-y-1 text-gray-800 dark:text-gray-300">
            <li>Rows from Involve: {summary.partner_rows}</li>
            <li>Unchanged: {summary.unchanged}</li>
            <li>Not yet stored (new): {summary.new_rows}</li>
            <li>Held rows (the guards decide): {summary.held_rows}</li>
            <li>
              Skipped, would move a final status back:{" "}
              {summary.skipped_backwards}
            </li>
            {summary.in_lookback ? null : (
              <li>
                Final rows left alone (month older than four months):{" "}
                {summary.skipped_final}
              </li>
            )}
            {summary.skipped_never_stored_before_floor ? (
              <li>
                Not imported (never stored, before{" "}
                {summary.never_stored_floor_cohort ?? "the floor month"}):{" "}
                {summary.skipped_never_stored_before_floor}
              </li>
            ) : null}
            <li>
              Would become approved: {summary.newly_approved.count} ·{" "}
              {formatAmounts(summary.newly_approved.payout_by_currency)}
            </li>
          </ul>
          {Object.keys(summary.transitions).length > 0 ? (
            <table className="text-head-md-desc min-w-full text-left">
              <thead className="text-head-sm-desc text-gray-600 uppercase">
                <tr>
                  <th className="py-1 pr-3">Change</th>
                  <th className="py-1 pr-3">Rows</th>
                  <th className="py-1">Payout</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(summary.transitions).map(([change, value]) => (
                  <tr
                    key={change}
                    className="border-t border-gray-100 dark:border-gray-800"
                  >
                    <td className="py-1 pr-3">{change}</td>
                    <td className="py-1 pr-3">{value.count}</td>
                    <td className="py-1">
                      {formatAmounts(value.payout_by_currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-gray-600 dark:text-gray-400">
              No stored status would change.
            </p>
          )}
          {summary.truncated ? (
            <p className="text-amber-700 dark:text-amber-600" role="note">
              The preview stopped after {summary.pages_read} pages of Involve
              rows. Applying reads up to {summary.bounds.apply_max_pages} pages.
            </p>
          ) : null}
          <p className="text-head-sm-desc text-gray-600">{summary.note}</p>

          {canApply ? (
            <ConfirmMoneyOperation
              previewToken={preview?.preview_token}
              confirmLabel={`Apply refresh for ${summary.cohort}`}
              effect={`Re-reads Involve for ${summary.cohort} and moves stored statuses forward. Approved conversions become withdrawable. A row that would move backwards is skipped${summary.never_stored_floor_cohort ? `, and a row GoGoCash has never stored is imported only from ${summary.never_stored_floor_cohort} on` : ""}.`}
              disabled={!summary.enabled}
              disabledReason="Involve reconciliation is switched off on this server."
              onConfirm={(fields) =>
                applyPartnerRefresh({ ...fields, cohort: summary.cohort })
              }
              onDone={(answer) => {
                const result = answer as PartnerRefreshResult;
                const message = describeRefreshResult(result);
                if (
                  result.operation_status === "completed" &&
                  !result.partner_read_failed
                ) {
                  toast.success(message);
                } else {
                  toast.error(message);
                }
                setPreview(null);
              }}
            />
          ) : (
            <p className="text-gray-600 dark:text-gray-400">
              Applying a month-wide refresh needs a Super Admin.
            </p>
          )}
        </section>
      ) : null}
    </div>
  );
}
