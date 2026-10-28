"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import {
  applyAttributionRepair,
  getAttributionRepairs,
  previewAttributionRepair,
  undoAttributionRepair,
  type AttributionRepairPreview,
  type AttributionRepairRecord,
} from "@/lib/api/referralRepairApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

/**
 * Repairing a friend's recorded inviter (#2608), on the friend's member page.
 *
 * The server decides everything; this panel only makes the decision visible
 * before it is taken:
 *  - PREVIEW FIRST. Apply does not exist until a preview for the exact value
 *    typed has come back allowed, so nobody applies a repair they have not seen
 *    the effects of.
 *  - A REASON, ALWAYS. The button stays disabled until one is typed; the server
 *    refuses one under five characters anyway.
 *  - REFUSALS AS WRITTEN. A blocked preview shows the server's own sentence,
 *    and a refused write is toasted through getApiErrorMessage — never a
 *    generic "something went wrong".
 *  - SUPER ADMIN ONLY (founder decision D17). The API refuses Apply and Undo
 *    for every other role, so only a Super Admin is offered them; everyone
 *    else can preview and read the history, and is told who can apply.
 *
 * Only a MISSING inviter can be added (owner decision on #2608). A friend who
 * already has one, or for whom any referral reward has been paid, is refused
 * by the server with the reason.
 */

const REASON_MIN = 5;

/** Shown to every role the API refuses for apply and undo (#2608 D17). */
const SUPERADMIN_ONLY = "Only a Super Admin can apply or undo a repair.";

const FIELD =
  "text-head-sm mt-1 w-full rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-gray-900 dark:border-gray-800 dark:text-white";
const LABEL = "text-head-sm-desc mt-3 block text-gray-600 dark:text-gray-400";
const PRIMARY =
  "bg-brand-500 text-head-sm rounded-lg px-4 py-2 font-medium text-white disabled:opacity-50";
const SECONDARY =
  "text-head-sm rounded-lg border border-gray-200 px-4 py-2 font-medium text-gray-900 disabled:opacity-50 dark:border-gray-800 dark:text-white";

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString("en-GB", { hour12: false });
}

function HistoryRow({
  record,
  onUndo,
  busy,
  canWrite,
}: {
  record: AttributionRepairRecord;
  onUndo: (reason: string) => void;
  busy: boolean;
  /** Only a Super Admin may undo (#2608 D17). */
  canWrite: boolean;
}) {
  const [reason, setReason] = useState("");
  const canUndo = canWrite && record.action === "set" && !record.undone;
  const inputId = `undo-reason-${record.id}`;

  return (
    <li className="rounded-xl border border-gray-200 p-3 dark:border-gray-800">
      <p className="text-head-sm text-gray-900 dark:text-white">
        {record.action === "set"
          ? `Inviter set to ${record.to_inviter ?? "—"}`
          : `Repair undone — inviter back to ${record.to_inviter ?? "none"}`}
        {record.undone ? " (undone)" : ""}
      </p>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {when(record.occurred_at)} by {record.actor_label} · #{record.seq}
        {record.hash_ok ? "" : " · record failed its integrity check"}
      </p>
      <p className="text-head-sm mt-1 text-gray-900 dark:text-white">
        {record.reason}
      </p>
      {canUndo ? (
        <div className="mt-2">
          <label className={LABEL} htmlFor={inputId}>
            Undo reason
          </label>
          <input
            className={FIELD}
            id={inputId}
            onChange={(event) => setReason(event.target.value)}
            value={reason}
          />
          <button
            className={`${SECONDARY} mt-2`}
            disabled={busy || reason.trim().length < REASON_MIN}
            onClick={() => onUndo(reason.trim())}
            type="button"
          >
            Undo
          </button>
        </div>
      ) : null}
    </li>
  );
}

function PreviewBox({ preview }: { preview: AttributionRepairPreview }) {
  return (
    <div className="mt-3 rounded-xl border border-gray-200 p-3 dark:border-gray-800">
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Current inviter:{" "}
        {preview.current_inviter
          ? `${preview.current_inviter.username || "—"} (${preview.current_inviter.id})`
          : "none recorded"}
      </p>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Proposed inviter:{" "}
        {preview.proposed_inviter
          ? `${preview.proposed_inviter.username || "—"} (${preview.proposed_inviter.id})`
          : "—"}
      </p>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Referral rewards already credited for this friend:{" "}
        {preview.credited.count} ({preview.credited.total.toLocaleString()}{" "}
        points)
      </p>
      {preview.blocked ? (
        <p
          className="text-head-sm mt-2 text-red-700 dark:text-red-300"
          role="alert"
        >
          {preview.blocked.message}
        </p>
      ) : (
        <ul className="text-head-sm mt-2 list-disc pl-5 text-gray-900 dark:text-white">
          {preview.effects.summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function InviterRepairPanel({ friendId }: { friendId: string }) {
  const queryClient = useQueryClient();
  // #2608 D17: apply and undo are @Roles('superadmin') on the API, so only a
  // Super Admin is offered them. Every role can still preview and read history.
  const { apiRole } = usePermissions();
  const canWrite = isSuperadminApiRole(apiRole);
  const [inviter, setInviter] = useState("");
  const [reason, setReason] = useState("");
  const [previewed, setPreviewed] = useState<{
    inviter: string;
    preview: AttributionRepairPreview;
  } | null>(null);

  const historyQ = useQuery({
    queryKey: ["admin", "ref", "repairs", friendId],
    queryFn: () => getAttributionRepairs(friendId),
    enabled: Boolean(friendId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "ref"] });
  };

  const preview = useMutation({
    mutationFn: (value: string) => previewAttributionRepair(friendId, value),
    onError: (error) => toast.error(getApiErrorMessage(error)),
    onSuccess: (result, value) =>
      setPreviewed({ inviter: value, preview: result }),
  });

  const apply = useMutation({
    mutationFn: () =>
      applyAttributionRepair(friendId, {
        inviter: previewed!.inviter,
        reason: reason.trim(),
      }),
    onError: (error) => toast.error(getApiErrorMessage(error)),
    onSuccess: (result) => {
      toast.success(
        result.status === "already_applied"
          ? "That repair was already in place. Nothing changed."
          : "Inviter recorded. Nothing was paid now.",
      );
      setPreviewed(null);
      setReason("");
      setInviter("");
      refresh();
    },
  });

  const undo = useMutation({
    mutationFn: (input: { repairId: string; reason: string }) =>
      undoAttributionRepair(input.repairId, input.reason),
    onError: (error) => toast.error(getApiErrorMessage(error)),
    onSuccess: (result) => {
      toast.success(
        result.status === "already_undone"
          ? "That repair was already undone."
          : "Repair undone.",
      );
      refresh();
    },
  });

  const trimmed = inviter.trim();
  const current =
    previewed && previewed.inviter === trimmed ? previewed.preview : null;
  const history = historyQ.data ?? [];

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <h3 className="text-head-md font-semibold text-gray-900 dark:text-white">
        Repair inviter
      </h3>
      <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
        Adds a missing inviter for this member. It never moves a friend from one
        inviter to another and never pays or takes back money.
      </p>
      {canWrite ? null : (
        <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          {SUPERADMIN_ONLY}
        </p>
      )}

      <label className={LABEL} htmlFor={`repair-inviter-${friendId}`}>
        Inviter ID or code
      </label>
      <input
        className={FIELD}
        id={`repair-inviter-${friendId}`}
        onChange={(event) => setInviter(event.target.value)}
        value={inviter}
      />
      <button
        className={`${SECONDARY} mt-2`}
        disabled={!trimmed || preview.isPending}
        onClick={() => preview.mutate(trimmed)}
        type="button"
      >
        Preview
      </button>

      {current ? <PreviewBox preview={current} /> : null}

      {current?.allowed && canWrite ? (
        <>
          <label className={LABEL} htmlFor={`repair-reason-${friendId}`}>
            Reason (required)
          </label>
          <input
            className={FIELD}
            id={`repair-reason-${friendId}`}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Support ticket and what was checked"
            value={reason}
          />
          <button
            className={`${PRIMARY} mt-2`}
            disabled={apply.isPending || reason.trim().length < REASON_MIN}
            onClick={() => apply.mutate()}
            type="button"
          >
            Apply repair
          </button>
        </>
      ) : null}

      <h4 className="text-head-sm mt-5 font-semibold text-gray-900 dark:text-white">
        Repair history
      </h4>
      {historyQ.isError ? (
        <p
          className="text-head-sm-desc text-red-700 dark:text-red-300"
          role="alert"
        >
          {getApiErrorMessage(historyQ.error)}
        </p>
      ) : history.length === 0 ? (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          No repairs for this member.
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {history.map((record) => (
            <HistoryRow
              busy={undo.isPending}
              canWrite={canWrite}
              key={record.id}
              onUndo={(value) =>
                undo.mutate({ repairId: record.id, reason: value })
              }
              record={record}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
