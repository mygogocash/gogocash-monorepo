"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getPartnerLists,
  postPartnerListAccept,
  postPartnerListAcceptPreview,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { PartnerListAcceptPreview, PartnerListStatus } from "@/types/api";

const QUERY_KEY = ["admin", "partner-lists"] as const;
const REASON_MIN = 10;
const REASON_MAX = 500;

function formatUtc(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "never";
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

function brands(count: number | null): string {
  if (count === null) return "no good list on record";
  return `${count.toLocaleString()} ${count === 1 ? "brand" : "brands"}`;
}

/**
 * #3112 accept this list. The short-list guard refuses to hide anything while
 * a partner's list is under 80% of its last good list, and emails ops. This
 * panel shows that refusal to every admin. Only a super admin gets the accept
 * action (the API allows no one else), and it is preview then confirm with a
 * reason. Accepting hides and shows nothing by itself: the next sync does,
 * through the normal guarded path.
 */
export default function PartnerListGuardPanel() {
  const { apiRole } = usePermissions();
  const isSuper = isSuperadminApiRole(apiRole);
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: getPartnerLists });

  if (query.isError) {
    return (
      <p
        role="alert"
        className="text-head-sm rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
      >
        Could not load the partner list checks:{" "}
        {getApiErrorMessage(query.error)}
      </p>
    );
  }

  const refused = (query.data?.data ?? []).filter((row) => row.refused);
  if (refused.length === 0) return null;

  return (
    <section aria-label="Partner lists" className="space-y-3">
      {refused.map((row) => (
        <RefusedListCard key={row.source} row={row} isSuper={isSuper} />
      ))}
    </section>
  );
}

function RefusedListCard({
  row,
  isSuper,
}: {
  row: PartnerListStatus;
  isSuper: boolean;
}) {
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [preview, setPreview] = useState<PartnerListAcceptPreview | null>(null);
  const [reason, setReason] = useState("");
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const previewAccept = useMutation({
    mutationFn: () => postPartnerListAcceptPreview(row.source),
    onSuccess: (data) => {
      if (!data.accept) {
        toast.error(
          `${row.partner}'s list can no longer be accepted. Showing the latest state.`,
        );
        refresh();
        return;
      }
      setReason("");
      setPreview(data);
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });

  const accept = useMutation({
    mutationFn: (body: {
      reason: string;
      confirm: true;
      refused_at: string;
      refused_count: number;
    }) => postPartnerListAccept(row.source, body),
    onSuccess: (result) => {
      setPreview(null);
      setReason("");
      toast.success(
        result.status === "already_accepted"
          ? `${row.partner}'s list was already accepted${result.accepted_by_label ? ` by ${result.accepted_by_label}` : ""}.`
          : `${row.partner}'s list of ${brands(result.last_good_count)} is now its last good list.`,
      );
      refresh();
    },
    onError: (err) => {
      // A 409 means the list moved since the preview; it has to be previewed
      // again, so the stale one is dropped either way.
      setPreview(null);
      toast.error(getApiErrorMessage(err));
      refresh();
    },
  });

  const refusal = row.refused!;
  const plan = preview?.accept ?? null;
  const trimmed = reason.trim();
  const reasonOk = trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;
  const busy = previewAccept.isPending || accept.isPending;

  return (
    <div className="text-head-sm rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-600">
      <h2 className="font-semibold">
        {refusal.why === "feed_incomplete"
          ? `${row.partner}'s last list stopped early, so no brand was hidden`
          : `${row.partner}'s last list looked short, so no brand was hidden`}
      </h2>
      <p className="mt-1">
        Refused list: {brands(refusal.count)}, read {formatUtc(refusal.at)}.
      </p>
      <p>
        Last good list: {brands(row.last_good_count)}
        {row.last_good_at ? `, read ${formatUtc(row.last_good_at)}` : ""}.
        {row.minimum_count !== null
          ? ` A list needs at least ${brands(row.minimum_count)} to hide anything.`
          : ""}
      </p>

      {row.cannot_accept_reason === "feed_incomplete" ? (
        <p className="mt-2">
          This list stopped before its last page, so it cannot be accepted. The
          next complete list is checked as usual.
        </p>
      ) : null}
      {row.cannot_accept_reason === "empty_list" ? (
        <p className="mt-2">
          This list had no brands, so it cannot be accepted.
        </p>
      ) : null}

      {row.can_accept && !isSuper ? (
        <p className="mt-2">
          If the brands really left {row.partner}, a super admin can accept this
          list here as the new normal.
        </p>
      ) : null}

      {row.can_accept && isSuper && !plan ? (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p>
            If the brands really left {row.partner}, accept this list as the new
            normal. The next sync then hides the brands it no longer lists.
          </p>
          <button
            type="button"
            className="text-head-sm rounded-lg border border-amber-500 px-3 py-2 font-medium text-amber-950 disabled:opacity-50 dark:text-amber-600"
            onClick={() => previewAccept.mutate()}
            disabled={busy}
          >
            Accept this list
          </button>
        </div>
      ) : null}

      {row.can_accept && isSuper && plan ? (
        <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-white/60 p-3 dark:border-amber-800 dark:bg-transparent">
          <p>
            Accepting makes {plan.new_last_good_count} brands the last good list
            (was {preview?.last_good_count ?? "none"}). The next {row.partner}{" "}
            sync may then hide the brands {row.partner} no longer lists, as long
            as its list has at least {plan.new_minimum_count} brands. Nothing is
            hidden or shown now.
          </p>
          <label htmlFor={reasonId} className="block font-medium">
            Why is this the new normal?
          </label>
          <textarea
            id={reasonId}
            value={reason}
            maxLength={REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            placeholder="What confirmed the brands left (at least 10 characters)"
            className="text-head-sm w-full rounded-lg border border-gray-300 p-2 text-gray-900 dark:border-gray-600 dark:bg-transparent dark:text-white"
            rows={3}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="text-head-sm rounded-lg px-3 py-2"
              onClick={() => {
                setPreview(null);
                setReason("");
              }}
              disabled={accept.isPending}
            >
              Cancel
            </button>
            <button
              type="button"
              className="bg-brand-500 text-head-sm rounded-lg px-3 py-2 font-medium text-white disabled:opacity-50"
              disabled={!reasonOk || busy}
              onClick={() =>
                accept.mutate({
                  reason: trimmed,
                  confirm: true,
                  refused_at: plan.refused_at,
                  refused_count: plan.refused_count,
                })
              }
            >
              {`Accept ${plan.refused_count} brands`}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
