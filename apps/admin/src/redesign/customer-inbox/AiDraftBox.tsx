"use client";

import { adminV2SupportAiDraftText } from "@gogocash/contracts";

import { useSupportAiDraft } from "@/lib/supportAiDraft";
import {
  draftIsUsable,
  handoffLabel,
  recheckLabel,
} from "@/lib/supportAiDraftModel";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";

/**
 * The AI draft above the reply box (support AI stage 3), in the redesign
 * kit. "Use draft" only fills the reply box; nothing is sent from here.
 * Hidden while drafts are off and the chat has no stored draft.
 */
export default function AiDraftBox({
  threadId,
  mayWrite,
  latestCustomerMessageId,
  onUse,
}: {
  threadId: string;
  mayWrite: boolean;
  latestCustomerMessageId: string | null;
  onUse: (text: string) => void;
}) {
  const ai = useSupportAiDraft(threadId);
  if (!ai.show) return null;
  const draft = ai.draft;
  const outdated =
    draft !== null &&
    latestCustomerMessageId !== null &&
    draft.messageId !== latestCustomerMessageId;
  const handoff =
    draft !== null &&
    (draft.kind === "handoff" || draft.decision === "handoff");

  return (
    <section
      aria-label="AI draft"
      className="rounded-ggc-xl bg-ggc-subtle flex flex-col gap-1.5 px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-ggc-body text-ggc-ink font-bold">AI draft</span>
        {draft ? (
          <span className="text-ggc-body text-ggc-ink-muted">
            {formatDateTimeLine(draft.createdAt)}
          </span>
        ) : null}
        <span className="flex-auto" />
        {mayWrite && ai.enabled ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={ai.asking}
            onClick={ai.ask}
          >
            {ai.asking
              ? "Drafting…"
              : draft && !outdated
                ? "Draft again"
                : "Draft with AI"}
          </Button>
        ) : null}
      </div>
      {ai.problem ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {ai.problem}
        </p>
      ) : null}
      {!draft ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {mayWrite
            ? "Ask the AI for a reply to the customer’s latest message. You check it before anything is sent."
            : "No AI draft for this chat yet."}
        </p>
      ) : (
        <>
          {outdated ? (
            <p className="text-ggc-body text-ggc-ink m-0">
              The customer wrote again after this draft. Draft again to answer
              the newest message.
            </p>
          ) : null}
          {handoff ? (
            <div className="text-ggc-body text-ggc-ink flex flex-col gap-0.5">
              <span className="font-bold">
                {draft.handoffPriority === "high"
                  ? "Hand to staff (urgent)"
                  : "Hand to staff"}
              </span>
              <span>{handoffLabel(draft.handoffReason)}</span>
              {draft.summaryForStaff ? (
                <span>{draft.summaryForStaff}</span>
              ) : null}
            </div>
          ) : null}
          {draft.bubbles.length > 0 ? (
            <ol className="m-0 flex list-none flex-col gap-1 p-0">
              {draft.bubbles.map((bubble, index) => (
                <li
                  key={index}
                  className="rounded-ggc-lg bg-ggc-surface-raised text-ggc-body text-ggc-ink px-3 py-2 whitespace-pre-wrap"
                >
                  {bubble}
                </li>
              ))}
            </ol>
          ) : null}
          {draft.sticker ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              The AI suggests ending with a sticker.
            </p>
          ) : null}
          {draft.recheck.length > 0 ? (
            <p className="text-ggc-body text-ggc-ink m-0">
              {`Check before sending: ${draft.recheck.map(recheckLabel).join(", ")}.`}
            </p>
          ) : null}
          {mayWrite && draftIsUsable(draft) ? (
            <div>
              <Button
                type="button"
                size="sm"
                onClick={() => onUse(adminV2SupportAiDraftText(draft))}
              >
                Use draft
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
