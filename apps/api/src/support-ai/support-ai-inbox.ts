import type {
  AdminV2SupportAiDraft,
  SupportChannel,
} from '@gogocash/contracts';

import type { DraftRequest, ThreadTurn } from './support-ai-draft.engine';
import type { StoredSupportAiDraft } from './support-ai-store.port';

/** How many messages before the customer's newest one the AI reads. */
export const SUPPORT_AI_TRANSCRIPT_TURNS = 20;
/** A longer message is cut here; customer text is capped lower anyway. */
const TURN_TEXT_MAX = 2000;

/** The staff view of a message, as the inbox's thread read returns it. */
export type InboxMessageForAi = {
  id: string;
  direction: string;
  body: string;
  kind: string;
  deliveryState: string;
};

/**
 * What the AI answers: the chat's newest customer text, with the messages
 * before it, oldest first. Only typed text counts (no topic taps, system
 * lines or auto-replies), and a staff reply only once it was delivered.
 * Null when the chat has no customer text.
 */
export function transcriptForAi(
  messages: readonly InboxMessageForAi[],
): { messageId: string; transcript: ThreadTurn[] } | null {
  const turns = messages.flatMap((m): Array<ThreadTurn & { id: string }> => {
    const text = m.body.trim();
    if (m.kind !== 'text' || !text) return [];
    if (m.direction === 'inbound') {
      return [{ id: m.id, role: 'customer', text }];
    }
    if (m.direction === 'outbound' && m.deliveryState === 'sent') {
      return [{ id: m.id, role: 'admin', text }];
    }
    return [];
  });
  let last = turns.length - 1;
  while (last >= 0 && turns[last].role !== 'customer') last -= 1;
  if (last < 0) return null;
  const window = turns.slice(
    Math.max(0, last + 1 - SUPPORT_AI_TRANSCRIPT_TURNS),
    last + 1,
  );
  return {
    messageId: turns[last].id,
    transcript: window.map((t) => ({
      role: t.role,
      text: t.text.slice(0, TURN_TEXT_MAX),
    })),
  };
}

export function aiChannel(channel: SupportChannel): DraftRequest['channel'] {
  return channel === 'line_oa' ? 'line' : channel;
}

/** The admin view of a stored draft. Its cost and expiry stay on the server. */
export function adminDraftView(
  draft: StoredSupportAiDraft,
): AdminV2SupportAiDraft {
  return {
    messageId: draft.message_id,
    kind: draft.kind,
    decision: draft.decision,
    bubbles: [...draft.bubbles],
    sticker: draft.sticker,
    handoffReason: draft.handoff_reason,
    handoffPriority: draft.handoff_priority,
    summaryForStaff: draft.summary_for_staff,
    recheck: [...draft.recheck],
    confidence: draft.confidence,
    lookupsUsed: [...draft.lookups_used],
    createdAt: draft.created_at.toISOString(),
  };
}
