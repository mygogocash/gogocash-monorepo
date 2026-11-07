"use client";

import type { ConversionRejectionReasonType } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useId, useState } from "react";
import toast from "react-hot-toast";

import SecondaryButton from "@/components/ui/button/SecondaryButton";
import { usePermissions } from "@/hooks/usePermissions";
import {
  REJECTION_REASON_TYPE_LABEL,
  REJECTION_REASON_TYPE_OPTIONS,
  UNMAPPED_REJECTION_NOTES_LIMIT,
  listUnmappedRejectionNotes,
  mapRejectionNote,
  type UnmappedRejectionNote,
} from "@/lib/api/rejectionReasonsApi";
import { formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { opsSearchIdHref } from "@/lib/globalDashboardSearch";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

const QUERY_KEY = ["conversion", "rejection-notes", "unmapped"] as const;

const SOURCE_LABEL: Readonly<Record<string, string>> = {
  involve: "Involve Asia",
};

function sourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? (source || "—");
}

function seen(value: string | null): string {
  return formatDateTime(value, { seconds: false });
}

function countLine(rows: UnmappedRejectionNote[]): string {
  const count = `${rows.length} ${rows.length === 1 ? "note" : "notes"} waiting for a reason type.`;
  return rows.length >= UNMAPPED_REJECTION_NOTES_LIMIT
    ? `${count} Showing the ${UNMAPPED_REJECTION_NOTES_LIMIT} most recently seen.`
    : count;
}

/**
 * Admin → Conversion Management → Rejection notes (#3131).
 *
 * Partner notes on rejected orders that the rules could not sort into one of
 * the six reason types, most recently seen first. HQ only, like the API,
 * because the notes come from every market's partner feed.
 *
 * Choosing a type mirrors the API's `approver` + conversion:manage floor; the
 * API stays the enforcement and logs every save. A saved type applies to
 * rejected orders ingested from then on and never changes a status, an amount
 * or a payout. The partner's note is shown because this screen is admin-only;
 * members see only the type.
 */
export default function RejectionNotesPanel() {
  const { apiRole, can, isHq } = usePermissions();
  const canMap =
    isHq &&
    meetsApiRoleFloor(apiRole, "approver", () => can("conversion:manage"));
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const [choices, setChoices] = useState<
    Record<string, ConversionRejectionReasonType>
  >({});

  const query = useQuery<UnmappedRejectionNote[]>({
    queryKey: QUERY_KEY,
    queryFn: () => listUnmappedRejectionNotes(),
    enabled: isHq,
  });
  const save = useMutation({
    mutationFn: (input: {
      note: string;
      type: ConversionRejectionReasonType;
    }) => mapRejectionNote(input),
    onSuccess: (result, variables) => {
      toast.success(
        `Saved as "${REJECTION_REASON_TYPE_LABEL[result.type]}". The change is in the activity log.`,
      );
      setChoices((prev) => {
        const next = { ...prev };
        delete next[variables.note];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Couldn't save the reason type."));
    },
  });

  if (!isHq) {
    return (
      <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
        Unsorted rejection notes are for head-office admins only.
      </p>
    );
  }

  const rows = query.data ?? null;
  const loadError = query.error
    ? getApiErrorMessage(query.error, "Couldn't load unsorted notes.")
    : null;

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          Notes a partner sent with a rejected order that our rules could not
          sort into a reason type. Members never see these notes; they see the
          type. Choosing a type here applies it to rejected orders with the same
          note from now on. It never changes a status, an amount or a payout,
          and every save is in the activity log.
        </p>
        {rows ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {countLine(rows)}
          </p>
        ) : null}
        {rows && !canMap ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            Choosing a reason type needs the Admin role (approver) or a role
            with conversion management.
          </p>
        ) : null}
      </div>

      {loadError ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {loadError}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!rows && !loadError ? (
        <p className="text-head-md-desc text-gray-600">
          Loading unsorted notes…
        </p>
      ) : null}
      {rows && rows.length === 0 ? (
        <p className="text-head-md-desc text-gray-600">
          No unsorted notes. Every partner note on a rejected order has a reason
          type.
        </p>
      ) : null}

      {rows && rows.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="text-head-md-desc min-w-full text-left">
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Partner note</th>
                <th className="px-3 py-2">Partner</th>
                <th className="px-3 py-2">Orders seen</th>
                <th className="px-3 py-2">First seen</th>
                <th className="px-3 py-2">Last seen</th>
                <th className="px-3 py-2">Example orders</th>
                {canMap ? <th className="px-3 py-2">Reason type</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const noteId = `${idPrefix}-note-${index}`;
                const choice = choices[row.noteKey] ?? "";
                const saving =
                  save.isPending && save.variables?.note === row.noteKey;
                return (
                  <tr
                    key={row.noteKey}
                    className="border-t border-gray-100 align-top dark:border-gray-800"
                  >
                    <td
                      id={noteId}
                      className="max-w-md px-3 py-2 break-words whitespace-pre-wrap"
                    >
                      {row.sampleNote}
                    </td>
                    <td className="px-3 py-2">{sourceLabel(row.source)}</td>
                    <td className="px-3 py-2">{row.sightings}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {seen(row.firstSeenAt)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {seen(row.lastSeenAt)}
                    </td>
                    <td className="px-3 py-2">
                      {row.exampleConversionIds.length === 0 ? (
                        "—"
                      ) : (
                        <span className="flex flex-wrap gap-x-2">
                          {row.exampleConversionIds.map((id) => (
                            <Link
                              key={id}
                              href={opsSearchIdHref(String(id))}
                              className="text-brand-500 dark:text-brand-400 font-mono underline"
                            >
                              {id}
                            </Link>
                          ))}
                        </span>
                      )}
                    </td>
                    {canMap ? (
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label="Reason type"
                            aria-describedby={noteId}
                            value={choice}
                            disabled={save.isPending}
                            onChange={(event) => {
                              const value = event.target
                                .value as ConversionRejectionReasonType;
                              setChoices((prev) => ({
                                ...prev,
                                [row.noteKey]: value,
                              }));
                            }}
                            className="rounded-md border border-gray-300 bg-white px-2 py-1 dark:border-gray-600 dark:bg-gray-900"
                          >
                            <option value="" disabled>
                              Choose a type
                            </option>
                            {REJECTION_REASON_TYPE_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <SecondaryButton
                            variant="blue"
                            aria-describedby={noteId}
                            disabled={!choice || save.isPending}
                            onClick={() => {
                              if (!choice) return;
                              save.mutate({ note: row.noteKey, type: choice });
                            }}
                          >
                            {saving ? "Saving…" : "Save"}
                          </SecondaryButton>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
