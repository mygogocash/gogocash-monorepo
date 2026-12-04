import type { DraftOutcome } from './support-ai-draft.engine';

/**
 * The auto-send gate (support AI, later stage). It decides whether a finished
 * draft may go to the customer without a person pressing Send. It sends
 * nothing itself, and nothing calls it yet.
 *
 * Off by default: it says "send" only when `SUPPORT_AI_AUTO_SEND_ENABLED` is
 * exactly "1" AND the draft's topic is named in `SUPPORT_AI_AUTO_SEND_TOPICS`.
 * The owner turns topics on one at a time.
 */

/** The only topics that may ever be auto-sent: plain facts, no money at stake. */
export const AUTO_SEND_TOPICS = [
  'greeting',
  'how_it_works',
  'download_app',
  'shopping_tips',
  'cashback_vs_discount',
  'withdraw_min_fee',
  'missing_order_form',
] as const;

export type AutoSendTopic = (typeof AUTO_SEND_TOPICS)[number];

export type AutoSendSwitches = {
  enabled: boolean;
  topics: ReadonlySet<AutoSendTopic>;
};

export type AutoSendRefusal =
  | 'switched_off'
  | 'not_a_draft'
  | 'bot_question'
  | 'not_a_reply'
  | 'handoff'
  | 'not_sure'
  | 'recheck'
  | 'no_words'
  | 'human_claim'
  | 'too_many_messages'
  | 'topic_off';

export type AutoSendDecision =
  { send: true } | { send: false; reason: AutoSendRefusal };

/**
 * "Are you a bot?" always goes to a person: an auto-sent reply must never
 * claim to be human (the owner's "แอดมินเป็นคนจริงๆค่ะ" is for drafts only).
 */
const BOT_QUESTION =
  /บอท|เอไอ|คนจริง|หุ่นยนต์|มนุษย์|เป็นคน|ใช่คน|คนไหม|คนมั้ย|คนรึเปล่า|คนหรือเปล่า|\bbot\b|\bai\b|robot|chatgpt|automated|\bhuman\b|\bperson\b/i;

/** A reply that says it is a person (or not a bot) is for staff to send. */
const HUMAN_CLAIM = /คนจริง|เป็นคน|มนุษย์|ไม่ใช่บอท|\bhuman\b|real person|not a bot/i;

/**
 * The owner's rule: 1-2 bubbles, at most 3. LINE also takes at most 5
 * messages in one call, and a sticker is one of them.
 */
const MAX_BUBBLES = 3;
const LINE_MESSAGES_PER_CALL = 5;

function isAutoSendTopic(v: string): v is AutoSendTopic {
  return (AUTO_SEND_TOPICS as readonly string[]).includes(v);
}

/** Read per request, so unsetting the switch stops auto-send at once. */
export function readAutoSendSwitches(
  env: NodeJS.Dict<string> = process.env,
): AutoSendSwitches {
  const topics = (env.SUPPORT_AI_AUTO_SEND_TOPICS ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(isAutoSendTopic);
  return {
    enabled: env.SUPPORT_AI_AUTO_SEND_ENABLED === '1',
    topics: new Set(topics),
  };
}

/**
 * May this draft be sent without a person? Every check must pass; the first
 * one that fails is the reason. When in doubt, the answer is no.
 */
export function autoSendDecision(
  input: {
    outcome: DraftOutcome;
    /** The id of the customer message this draft answers. */
    messageId: string;
    /**
     * The topic tagged on a customer message, with that message's id, or null.
     * It counts only when it was tagged on the very message the draft
     * answers: an older tap in the thread never approves a newer reply.
     */
    topic: { messageId: string; value: string } | null;
    /**
     * Every customer message in the thread, oldest first. A bot question
     * anywhere in the thread keeps the whole chat with staff.
     */
    customerTexts: readonly string[];
  },
  switches: AutoSendSwitches,
): AutoSendDecision {
  const no = (reason: AutoSendRefusal): AutoSendDecision => ({
    send: false,
    reason,
  });
  if (!switches.enabled) return no('switched_off');
  if (input.outcome.kind !== 'draft') return no('not_a_draft');
  if (input.customerTexts.some((t) => BOT_QUESTION.test(t))) {
    return no('bot_question');
  }
  const d = input.outcome.draft;
  if (d.decision !== 'reply') return no('not_a_reply');
  if (d.handoff !== null) return no('handoff');
  if (d.confidence !== 'high') return no('not_sure');
  // Facts the AI asked staff to confirm are not confirmed without staff.
  if (d.recheck.length > 0) return no('recheck');
  if (!d.bubbles.some((b) => b.trim() !== '')) return no('no_words');
  if (d.bubbles.some((b) => HUMAN_CLAIM.test(b))) return no('human_claim');
  const messages = d.bubbles.length + (d.sticker ? 1 : 0);
  if (d.bubbles.length > MAX_BUBBLES || messages > LINE_MESSAGES_PER_CALL) {
    return no('too_many_messages');
  }
  const topic = input.topic;
  if (
    !topic ||
    topic.messageId !== input.messageId ||
    !isAutoSendTopic(topic.value) ||
    !switches.topics.has(topic.value)
  ) {
    return no('topic_off');
  }
  return { send: true };
}
