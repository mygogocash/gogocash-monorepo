"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import {
  applyAttributionRepair,
  getAttributionRepairs,
  previewAttributionRepair,
  undoAttributionRepair,
  type AttributionRepairPreview,
} from "@/lib/api/referralRepairApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import StatusPill from "../ui/StatusPill";

import {
  DrillBlock,
  FORM_BOX,
  FORM_CONTROL,
  FORM_FIELD,
  FORM_LABEL,
} from "./MemberDrill";
import {
  repairHistoryLines,
  repairPreviewLines,
  type RepairLine,
} from "./memberReferrals";

/** The server refuses a reason under five characters (#2608). */
const REASON_MIN = 5;

/** Shown to every role the API refuses for apply and undo (#2608 D17). */
const SUPERADMIN_ONLY = "Only a Super Admin can apply or undo a repair.";

function historyColumns(
  onUndo: (line: RepairLine) => void,
  canWrite: boolean,
): readonly DataTableColumn<RepairLine>[] {
  return [
    {
      key: "date",
      header: "Date",
      width: "140px",
      cell: (row) => (
        <TextCell sub={row.time || undefined}>{row.date}</TextCell>
      ),
    },
    {
      key: "change",
      header: "Change",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell strong>{row.change}</TextCell>,
    },
    {
      key: "reason",
      header: "Reason",
      width: "minmax(0, 1.2fr)",
      cell: (row) => <TextCell>{row.reason}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "130px",
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <StatusPill label={row.status.label} tone={row.status.tone} />
          {row.statusSub ? (
            <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
              {row.statusSub}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "by",
      header: "By",
      width: "110px",
      cell: (row) => <TextCell>{row.by}</TextCell>,
    },
    {
      key: "action",
      header: "Action",
      width: "90px",
      cell: (row) =>
        canWrite && row.canUndo ? (
          <Button
            variant="secondary"
            size="sm"
            data-repair-undo={row.id}
            onClick={() => onUndo(row)}
          >
            Undo
          </Button>
        ) : null,
    },
  ];
}

/** The board's preview result: the 200px labels on the accent tint. */
function PreviewResult({ preview }: { preview: AttributionRepairPreview }) {
  const lines = repairPreviewLines(preview);
  const rows: readonly [string, string, string][] = [
    ["Current inviter", lines.current, "text-ggc-ink"],
    ["Proposed inviter", lines.proposed, "text-ggc-ink font-bold"],
    ["Rewards already credited", lines.credited, "text-ggc-ink"],
    [
      "After the repair",
      lines.blocked ?? lines.after,
      lines.blocked ? "text-ggc-danger" : "text-ggc-ink",
    ],
  ];
  return (
    <div
      role={lines.blocked ? "alert" : undefined}
      className="border-ggc-accent-tint-line bg-ggc-accent-tint rounded-ggc-xl flex flex-col gap-0.5 border py-2.5 pr-2 pl-4"
    >
      {rows.map(([label, value, look]) => (
        <div
          key={label}
          className="text-ggc-body grid min-h-8 grid-cols-[200px_minmax(0,1fr)] items-center gap-3"
        >
          <span className="text-ggc-ink-muted">{label}</span>
          <span className={`${look} [overflow-wrap:anywhere]`}>{value}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Adding a missing inviter for this member (#2608), as board 8A draws it:
 * preview first, then a reason, then Apply; the server decides and refuses in
 * its own words. Undo is not drawn; it stays because today's page has it
 * (owner left the call to us, 25 Oct 2026), with a required reason.
 * Apply and Undo are offered to a Super Admin only (founder decision D17),
 * the only role the API accepts for them; every role can preview and read
 * the history.
 */
export default function MemberRepairInviter({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  // #2608 D17: apply and undo are @Roles('superadmin') on the API, so only a
  // Super Admin is offered them. Every role can still preview and read history.
  const { apiRole } = usePermissions();
  const canWrite = isSuperadminApiRole(apiRole);
  const inviterId = useId();
  const reasonId = useId();
  const undoReasonId = useId();
  const [inviter, setInviter] = useState("");
  const [reason, setReason] = useState("");
  const [previewed, setPreviewed] = useState<{
    inviter: string;
    preview: AttributionRepairPreview;
  } | null>(null);
  const [undoing, setUndoing] = useState<RepairLine | null>(null);
  const [undoReason, setUndoReason] = useState("");
  // The reason form opens under the whole list, a screen away from a card's
  // Undo on a phone (#5707 S12): focus goes to its field, back to that Undo
  // on Cancel, and to the history's heading once the undo lands and the
  // Undo is gone.
  const undoReasonRef = useRef<HTMLInputElement>(null);
  const historyHeadingRef = useRef<HTMLHeadingElement>(null);
  const undoingId = undoing?.id ?? null;
  useEffect(() => {
    if (undoingId !== null) undoReasonRef.current?.focus();
  }, [undoingId]);

  const historyQ = useQuery({
    queryKey: ["admin", "ref", "repairs", userId],
    queryFn: () => getAttributionRepairs(userId),
  });
  const preview = useMutation({
    mutationFn: (value: string) => previewAttributionRepair(userId, value),
    onError: (error) => toast.error(getApiErrorMessage(error)),
    onSuccess: (result, value) =>
      setPreviewed({ inviter: value, preview: result }),
  });
  const apply = useMutation({
    mutationFn: (body: { inviter: string; reason: string }) =>
      applyAttributionRepair(userId, body),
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
      void queryClient.invalidateQueries({ queryKey: ["admin", "ref"] });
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
      setUndoing(null);
      setUndoReason("");
      historyHeadingRef.current?.focus();
      void queryClient.invalidateQueries({ queryKey: ["admin", "ref"] });
    },
  });

  const typed = inviter.trim();
  const current =
    previewed && previewed.inviter === typed ? previewed.preview : null;
  const canApply =
    current?.allowed === true &&
    reason.trim().length >= REASON_MIN &&
    !apply.isPending;
  const history = repairHistoryLines(historyQ.data ?? []);
  const canUndo =
    undoing !== null &&
    undoReason.trim().length >= REASON_MIN &&
    !undo.isPending;

  return (
    <>
      <DrillBlock
        title="Repair inviter"
        desc="Adds a missing inviter for this member. It never moves a friend from one inviter to another and never pays or takes back money."
      >
        <form
          className={FORM_BOX}
          onSubmit={(event) => {
            event.preventDefault();
            if (typed) preview.mutate(typed);
          }}
        >
          <div className={`${FORM_FIELD} flex-[1_1_280px]`}>
            <label htmlFor={inviterId} className={FORM_LABEL}>
              Inviter ID or code
            </label>
            <input
              id={inviterId}
              type="text"
              value={inviter}
              onChange={(event) => setInviter(event.target.value)}
              className={`${FORM_CONTROL} px-3`}
            />
          </div>
          <span className="flex self-end">
            <Button
              type="submit"
              variant="secondary"
              size="md"
              disabled={!typed || preview.isPending}
            >
              Preview
            </Button>
          </span>
        </form>
        {current ? <PreviewResult preview={current} /> : null}
        {canWrite ? (
          <form
            className={FORM_BOX}
            onSubmit={(event) => {
              event.preventDefault();
              if (canApply)
                apply.mutate({ inviter: typed, reason: reason.trim() });
            }}
          >
            <div className={`${FORM_FIELD} flex-[1_1_420px]`}>
              <label htmlFor={reasonId} className={FORM_LABEL}>
                Reason (required)
              </label>
              <input
                id={reasonId}
                type="text"
                placeholder="Support ticket and what was checked"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                className={`${FORM_CONTROL} px-3`}
              />
            </div>
            <span className="flex self-end">
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={!canApply}
              >
                Apply repair
              </Button>
            </span>
          </form>
        ) : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {SUPERADMIN_ONLY}
          </p>
        )}
      </DrillBlock>
      <DrillBlock
        title="Repair history"
        titleRef={historyHeadingRef}
        chip={`${history.length} ${history.length === 1 ? "repair" : "repairs"}`}
      >
        {historyQ.isError ? (
          <p className="text-ggc-body text-ggc-danger m-0" role="alert">
            {getApiErrorMessage(historyQ.error)}
          </p>
        ) : history.length === 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {historyQ.isPending ? "Loading…" : "No repairs for this member."}
          </p>
        ) : (
          <DataTable
            title="Repair history"
            columns={historyColumns((line) => {
              setUndoing(line);
              setUndoReason("");
            }, canWrite)}
            rows={history}
            rowKey={(row) => row.id}
            minWidth={780}
            stacked={{
              // The change and when: two repairs in one minute still read
              // apart (#5707 S12).
              title: (row) =>
                [`Repair ${row.change},`, row.date, row.time]
                  .filter(Boolean)
                  .join(" "),
              status: "status",
              facts: ["date", "change", "reason", "by"],
              action: "action",
            }}
          />
        )}
        {undoing ? (
          <form
            className={FORM_BOX}
            onSubmit={(event) => {
              event.preventDefault();
              if (canUndo) {
                undo.mutate({
                  repairId: undoing.id,
                  reason: undoReason.trim(),
                });
              }
            }}
          >
            <div className={`${FORM_FIELD} flex-[1_1_420px]`}>
              <label htmlFor={undoReasonId} className={FORM_LABEL}>
                Undo reason (required)
              </label>
              <input
                ref={undoReasonRef}
                id={undoReasonId}
                type="text"
                placeholder={`Why the repair of ${undoing.date} (${undoing.change}) is taken back`}
                value={undoReason}
                onChange={(event) => setUndoReason(event.target.value)}
                className={`${FORM_CONTROL} px-3`}
              />
            </div>
            <span className="flex flex-wrap gap-2 self-end">
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={() => {
                  // Back to the Undo that opened the form, in the table or
                  // on the card, whichever is drawn now.
                  const opener = document.querySelector<HTMLElement>(
                    `[data-repair-undo="${CSS.escape(undoing.id)}"]`,
                  );
                  setUndoing(null);
                  if (opener) opener.focus();
                  else historyHeadingRef.current?.focus();
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="danger"
                size="md"
                disabled={!canUndo}
              >
                Undo repair
              </Button>
            </span>
          </form>
        ) : null}
      </DrillBlock>
    </>
  );
}
