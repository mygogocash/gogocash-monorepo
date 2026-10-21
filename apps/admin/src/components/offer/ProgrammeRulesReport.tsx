"use client";

import Link from "next/link";
import { useState } from "react";

import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import {
  useProgrammeRulesReport,
  type ProgrammeRulesReportRow,
} from "@/lib/api/programmeRulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { CASHBACK_RULE_LABEL } from "@/lib/programmeRules";

const FILTERS = [
  {
    id: "prohibits_cashback",
    label: "Prohibit cashback",
    match: (row: ProgrammeRulesReportRow) => row.prohibits_cashback,
  },
  {
    id: "terms_changed",
    label: "Terms changed",
    match: (row: ProgrammeRulesReportRow) => row.terms_changed_since_check,
  },
  {
    id: "no_rules",
    label: "No rules yet",
    match: (row: ProgrammeRulesReportRow) => !row.has_rules,
  },
  {
    id: "recheck_due",
    label: "Re-check due",
    match: (row: ProgrammeRulesReportRow) => row.recheck_due,
  },
  { id: "all", label: "All live", match: () => true },
] as const;

type FilterId = (typeof FILTERS)[number]["id"];

function answer(value: boolean | null): string {
  return value === null ? "Not answered" : value ? "Yes" : "No";
}

function termsCell(row: ProgrammeRulesReportRow): string {
  if (!row.partner_terms_cashback) return "No partner text";
  const reading = CASHBACK_RULE_LABEL[row.partner_terms_cashback];
  return row.partner_terms_from === "stored_text"
    ? `${reading} (stored text)`
    : reading;
}

/**
 * #3130 slice D: every programme live in the app now, with its promotion
 * rules state. Read only: nothing here switches a programme off. Programmes
 * whose rules or partner terms prohibit cashback are listed first for a
 * person to decide (#3118); the API scopes the list to the admin's markets.
 */
export default function ProgrammeRulesReport() {
  const report = useProgrammeRulesReport();
  const [filter, setFilter] = useState<FilterId>("prohibits_cashback");

  if (report.isLoading) return <AdminTableSkeleton rows={6} />;
  if (report.isError) {
    return (
      <AdminQueryError
        title="Could not load programme rules"
        message={getApiErrorMessage(report.error)}
        onRetry={() => void report.refetch()}
      />
    );
  }
  const data = report.data;
  if (!data) {
    return (
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        Programme rules are not available on this environment.
      </p>
    );
  }
  const active = FILTERS.find((entry) => entry.id === filter) ?? FILTERS[0];
  const rows = data.rows.filter(active.match);
  const counts: Record<FilterId, number> = {
    prohibits_cashback: data.counts.prohibits_cashback,
    terms_changed: data.counts.terms_changed,
    no_rules: data.counts.no_rules,
    recheck_due: data.counts.recheck_due,
    all: data.counts.live,
  };

  return (
    <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        Programmes live in the app now. Nothing on this page switches a
        programme off: a programme whose rules prohibit cashback stays live
        until someone decides. A programme cannot be put live again until its
        rules are recorded and allow cashback.
      </p>
      <div
        role="tablist"
        aria-label="Filter programmes"
        className="flex flex-wrap gap-2"
      >
        {FILTERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={entry.id === filter}
            onClick={() => setFilter(entry.id)}
            className={`text-head-sm rounded-full border px-3 py-1 ${
              entry.id === filter
                ? "border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-400"
                : "border-gray-300 text-gray-800 dark:border-gray-600 dark:text-gray-300"
            }`}
          >
            {entry.label} ({counts[entry.id]})
          </button>
        ))}
      </div>
      {data.truncated ? (
        <p className="text-head-sm text-amber-700 dark:text-amber-600">
          Only the first 2,000 live programmes are listed.
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          No programmes in this list.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="text-head-sm w-full min-w-[720px] text-left">
            <thead className="text-gray-600 dark:text-gray-400">
              <tr>
                <th className="py-2 pr-3 font-medium">Programme</th>
                <th className="py-2 pr-3 font-medium">Partner id</th>
                <th className="py-2 pr-3 font-medium">Markets</th>
                <th className="py-2 pr-3 font-medium">Recorded rules</th>
                <th className="py-2 pr-3 font-medium">Partner text</th>
                <th className="py-2 pr-3 font-medium">
                  Partner allows cashback
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-gray-800 dark:divide-gray-800 dark:text-gray-300">
              {rows.map((row) => (
                <tr key={row.offer_id}>
                  <td className="py-2 pr-3">
                    <Link
                      href={`/brands/${encodeURIComponent(row.offer_id)}`}
                      className="text-brand-700 dark:text-brand-400 underline"
                    >
                      {row.name || row.offer_id}
                    </Link>
                  </td>
                  <td className="py-2 pr-3">
                    {row.source}:{row.programme_id ?? "-"}
                  </td>
                  <td className="py-2 pr-3">{row.countries.join(", ")}</td>
                  <td className="py-2 pr-3">
                    {row.has_rules
                      ? `${CASHBACK_RULE_LABEL[row.rules_cashback]}, checked ${row.checked_on ?? ""}`
                      : "None"}
                  </td>
                  <td className="py-2 pr-3">{termsCell(row)}</td>
                  <td className="py-2 pr-3">{answer(row.cashback_allowed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
