"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import toast from "react-hot-toast";

import { FrameIcon } from "../frame/frameIcons";
import ConfirmDialog from "../ui/ConfirmDialog";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";
import StatusPill from "../ui/StatusPill";

import type { BenefitCardModel } from "./memberBenefits";

type Action = "cancel" | "pause" | "resume" | "extend";

const ACTION_WORDS: Record<Action, string> = {
  pause: "Pause",
  resume: "Resume",
  extend: "Add days",
  cancel: "Cancel",
};
const EVERY_ACTION: readonly Action[] = ["pause", "resume", "extend", "cancel"];

// The board's 2px plan frames are the plus, info and violet inks (#A3195B,
// #2457C5 and #5B3FA8, the tokens' light values), so the tokens draw them:
// light is the same, and dark gets its own ink instead of 2.3:1 (#5705).
const FRAME: Record<BenefitCardModel["frame"], string> = {
  plus: "border-2 border-ggc-plus",
  info: "border-2 border-ggc-info",
  violet: "border-2 border-ggc-violet",
  line: "border border-ggc-line",
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";
// control-ok: the board's 32px Actions select.
const ACTIONS = `box-border h-8 rounded-ggc-md border border-ggc-line bg-ggc-field px-2.5 font-ggc text-ggc-body text-ggc-ink ${FOCUS}`;

function Rows({
  rows,
  line = false,
}: {
  rows: BenefitCardModel["rows"];
  line?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <dl
      className={`m-0 flex flex-col gap-1.5 ${line ? "border-ggc-line border-t pt-3" : ""}`}
    >
      {rows.map((row) => (
        <div key={row.label} className="flex justify-between gap-3">
          <dt className="text-ggc-body text-ggc-ink-muted">{row.label}</dt>
          <dd
            className={`text-ggc-body m-0 text-right font-medium ${row.info ? "text-ggc-info" : "text-ggc-ink"}`}
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * One plan card on board 3A: the plan, its state, dates and terms, a link to
 * its admin page and the Actions the classic card runs. Add days picks the new
 * billing date and sends the difference in days. Cancel asks first in the kit
 * ConfirmDialog, never the browser's own confirm (#5457): a refusal stays in
 * it in the server's words, and focus goes back to Actions once it closes.
 */
export default function MemberBenefitCard({
  card,
  /** The id the action calls take: the user for a membership, the subscription's own id. */
  actionId,
  act: run,
  refreshKey,
  noun,
  actions = EVERY_ACTION,
  cancelReason = false,
  listHref,
}: {
  card: BenefitCardModel;
  actionId: string | null;
  act: (
    id: string,
    action: Action,
    body?: { days?: number; reason?: string },
  ) => Promise<unknown>;
  refreshKey: readonly unknown[];
  noun: "Membership" | "Subscription";
  /**
   * The actions its API serves, in the board's order (#5469). The membership
   * routes serve Cancel alone; the subscription route serves all four.
   */
  actions?: readonly Action[];
  /** Cancel asks for a required reason and sends it (the membership DTO's rule). */
  cancelReason?: boolean;
  /** Where a missing record sends the admin back. */
  listHref?: string;
}) {
  const queryClient = useQueryClient();
  const [moving, setMoving] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const plan = noun.toLowerCase();
  const mutation = useMutation({
    mutationFn: ({
      action,
      days,
      reason,
    }: {
      action: Action;
      days?: number;
      reason?: string;
    }) =>
      run(
        actionId ?? "",
        action,
        action === "extend"
          ? { days }
          : action === "cancel" && reason
            ? { reason }
            : undefined,
      ),
    onSuccess: () => {
      toast.success(`${noun} updated`);
      void queryClient.invalidateQueries({ queryKey: refreshKey });
    },
  });
  // The cancel question draws its own failure; every other action draws its
  // failure under the card. Each failed request rejects with a new object, so
  // the kit reads and announces each failure as a new line.
  const failedAction = mutation.variables?.action;
  const cancelError =
    asking && failedAction === "cancel" ? mutation.error : null;
  const cardError =
    failedAction && failedAction !== "cancel" ? mutation.error : null;
  const replay = () => {
    if (mutation.isPending || !mutation.variables) return;
    mutation.mutate(mutation.variables);
  };

  const pick = (action: string) => {
    if (!actionId || !actions.includes(action as Action)) return;
    if (action === "extend") {
      setMoving(card.nextBilling.slice(0, 10));
    } else if (action === "cancel") {
      mutation.reset();
      setAsking(true);
    } else if (action === "pause" || action === "resume") {
      mutation.mutate({ action });
    }
  };

  const saveMove = () => {
    if (!moving) return;
    const days = Math.round(
      (new Date(moving).getTime() - new Date(card.nextBilling).getTime()) /
        86_400_000,
    );
    if (days !== 0) mutation.mutate({ action: "extend", days });
    setMoving(null);
  };

  return (
    <div
      data-benefit-card
      className={`rounded-ggc-xl bg-ggc-surface flex min-w-0 flex-col gap-3 p-4 ${FRAME[card.frame]}`}
    >
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-auto flex-col">
          <span className="text-ggc-card-title text-ggc-ink font-bold">
            {card.title}
          </span>
          <span className="text-ggc-caption text-ggc-ink-faint">
            {card.sub}
          </span>
        </div>
        {card.pill ? (
          <StatusPill label={card.pill.label} tone={card.pill.tone} />
        ) : null}
      </div>
      {card.empty ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">{card.empty}</p>
      ) : null}
      <Rows rows={card.rows} />
      {moving !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-ggc-body text-ggc-ink-muted flex items-center gap-2">
            New billing date
            <input
              type="date"
              value={moving}
              onChange={(event) => setMoving(event.target.value)}
              className={`${ACTIONS} px-2`}
            />
          </label>
          <button
            type="button"
            onClick={saveMove}
            className={`text-ggc-body text-ggc-accent font-medium ${FOCUS}`}
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setMoving(null)}
            className={`text-ggc-body text-ggc-ink-muted ${FOCUS}`}
          >
            Cancel
          </button>
        </div>
      ) : null}
      <Rows rows={card.rows2} line />
      <div className="border-ggc-line flex flex-wrap items-center gap-2 border-t pt-3">
        <Link
          href={card.admin.href}
          className={`text-ggc-body text-ggc-accent inline-flex items-center gap-1 font-medium underline ${FOCUS}`}
        >
          {card.admin.label}
          <FrameIcon name="chevronRight" size={14} />
        </Link>
        <span className="flex-auto" />
        {actionId ? (
          <label className="text-ggc-body text-ggc-ink-muted flex items-center gap-2">
            Actions
            <select
              value=""
              disabled={mutation.isPending}
              onChange={(event) => pick(event.target.value)}
              className={ACTIONS}
            >
              <option value="">Choose…</option>
              {actions.map((action) => (
                <option key={action} value={action}>
                  {ACTION_WORDS[action]}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <ErrorLine
        error={cardError}
        op="write"
        about={`Could not update this ${plan}.`}
        onRetry={replay}
        onReload={replay}
        listHref={listHref}
      />
      <ConfirmDialog
        open={asking}
        title={`Cancel this ${plan}?`}
        consequence={`The ${plan} is marked Cancelled now and does not renew.`}
        confirmLabel={`Cancel ${plan}`}
        tone="danger"
        reason={cancelReason ? { required: true } : undefined}
        busy={mutation.isPending}
        failure={
          <ErrorLine
            error={cancelError}
            op="write"
            about={`Could not cancel this ${plan}.`}
            onRetry={replay}
            onReload={replay}
            listHref={listHref}
            fields={cancelReason ? { reason: "Reason" } : undefined}
            onFixField={cancelReason ? () => focusLabeled("Reason") : undefined}
          />
        }
        onConfirm={(reason) => {
          // Closed once the answer is in, when Actions is on again, so focus
          // can go back to it.
          mutation.mutate(
            { action: "cancel", ...(cancelReason ? { reason } : {}) },
            { onSuccess: () => setAsking(false) },
          );
        }}
        onCancel={() => setAsking(false)}
      />
    </div>
  );
}
