"use client";

import { adminV2SupportAiDraftText } from "@gogocash/contracts";

import { ControlButton } from "@/components/ui/control/Control";
import { formatDateTime } from "@/lib/dateFormat";
import { useSupportAiDraft } from "@/lib/supportAiDraft";
import {
  draftIsUsable,
  handoffLabel,
  recheckLabel,
} from "@/lib/supportAiDraftModel";

/**
 * The AI draft above the reply box (support AI stage 3). Staff press "Draft
 * with AI", read the draft, and "Use draft" copies it into the reply box to
 * edit and send. Nothing is sent from here. Hidden while drafts are off and
 * the chat has no stored draft.
 */
export default function AiDraftPanel({
  threadId,
  canManage,
  latestCustomerMessageId,
  onUse,
}: {
  threadId: string;
  canManage: boolean;
  /** The chat's newest customer message, to flag a draft for an older one. */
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

  return (
    <section
      aria-label="AI draft"
      className="flex flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-white/[0.03]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-head-sm font-medium text-gray-900 dark:text-white">
          AI draft
        </p>
        {canManage && ai.enabled ? (
          <ControlButton
            size="S"
            role="secondary"
            disabled={ai.asking}
            onClick={ai.ask}
          >
            {ai.asking
              ? "Drafting…"
              : draft && !outdated
                ? "Draft again"
                : "Draft with AI"}
          </ControlButton>
        ) : null}
      </div>

      {ai.problem ? (
        <p role="alert" className="text-head-sm text-red-600 dark:text-red-300">
          {ai.problem}
        </p>
      ) : null}

      {!draft ? (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {canManage
            ? "Ask the AI for a reply to the customer's latest message. You check it before anything is sent."
            : "No AI draft for this chat yet."}
        </p>
      ) : (
        <>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Written {formatDateTime(draft.createdAt)}
            {draft.confidence ? ` · ${draft.confidence} confidence` : ""}
          </p>
          {outdated ? (
            <p className="text-head-sm text-amber-600">
              The customer wrote again after this draft. Draft again to answer
              the newest message.
            </p>
          ) : null}
          {draft.kind === "handoff" || draft.decision === "handoff" ? (
            <div className="text-head-sm text-gray-900 dark:text-white">
              <p className="font-medium">
                {draft.handoffPriority === "high"
                  ? "Hand to staff (urgent)"
                  : "Hand to staff"}
              </p>
              <p>{handoffLabel(draft.handoffReason)}</p>
              {draft.summaryForStaff ? <p>{draft.summaryForStaff}</p> : null}
            </div>
          ) : null}
          {draft.bubbles.length > 0 ? (
            <ol className="flex list-none flex-col gap-1 p-0">
              {draft.bubbles.map((bubble, index) => (
                <li
                  key={index}
                  className="text-head-sm rounded-lg bg-white p-2 whitespace-pre-wrap text-gray-900 dark:bg-gray-900 dark:text-white"
                >
                  {bubble}
                </li>
              ))}
            </ol>
          ) : null}
          {draft.sticker ? (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              The AI suggests ending with a sticker.
            </p>
          ) : null}
          {draft.recheck.length > 0 ? (
            <div className="text-head-sm text-gray-900 dark:text-white">
              <p className="font-medium">Check before sending</p>
              <ul className="list-disc pl-5">
                {draft.recheck.map((key) => (
                  <li key={key}>{recheckLabel(key)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {canManage && draftIsUsable(draft) ? (
            <div>
              <ControlButton
                size="S"
                role="primary"
                onClick={() => onUse(adminV2SupportAiDraftText(draft))}
              >
                Use draft
              </ControlButton>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
