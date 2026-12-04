import {
  autoSendDecision,
  readAutoSendSwitches,
  type AutoSendSwitches,
} from './support-ai-auto-send';
import type { DraftOutcome, SupportAiDraft } from './support-ai-draft.engine';

const ON: AutoSendSwitches = {
  enabled: true,
  topics: new Set(['download_app', 'withdraw_min_fee']),
};

function draft(over: Partial<SupportAiDraft> = {}): DraftOutcome {
  return {
    kind: 'draft',
    draft: {
      decision: 'reply',
      bubbles: ['ดาวน์โหลดแอปได้ที่นี่เลยค่ะ'],
      sticker: false,
      handoff: null,
      recheck: [],
      confidence: 'high',
      ...over,
    },
    lookupsUsed: [],
    costUsd: 0.001,
  };
}

function decide(
  outcome: DraftOutcome,
  opts: {
    topic?: string | null;
    texts?: string[];
    switches?: AutoSendSwitches;
  } = {},
) {
  return autoSendDecision(
    {
      outcome,
      messageId: 'm2',
      topic:
        opts.topic === undefined
          ? { messageId: 'm2', value: 'download_app' }
          : opts.topic === null
            ? null
            : { messageId: 'm2', value: opts.topic },
      customerTexts: opts.texts ?? ['โหลดแอปที่ไหนคะ'],
    },
    opts.switches ?? ON,
  );
}

describe('support AI auto-send switches', () => {
  it('is off unless the switch is exactly "1"', () => {
    expect(readAutoSendSwitches({}).enabled).toBe(false);
    for (const v of ['0', 'true', ' 1 ', 'yes', '']) {
      expect(
        readAutoSendSwitches({ SUPPORT_AI_AUTO_SEND_ENABLED: v }).enabled,
      ).toBe(false);
    }
    expect(
      readAutoSendSwitches({ SUPPORT_AI_AUTO_SEND_ENABLED: '1' }).enabled,
    ).toBe(true);
  });

  it('turns on only the known low-risk topics that are named', () => {
    const s = readAutoSendSwitches({
      SUPPORT_AI_AUTO_SEND_ENABLED: '1',
      SUPPORT_AI_AUTO_SEND_TOPICS: ' download_app, refunds ,greeting,,',
    });
    expect([...s.topics].sort()).toEqual(['download_app', 'greeting']);
    expect(readAutoSendSwitches({}).topics.size).toBe(0);
  });
});

describe('support AI auto-send gate', () => {
  it('sends a sure, plain reply on a topic that is switched on', () => {
    expect(decide(draft())).toEqual({ send: true });
  });

  it('sends nothing while the main switch is off', () => {
    expect(
      decide(draft(), { switches: { enabled: false, topics: ON.topics } }),
    ).toEqual({ send: false, reason: 'switched_off' });
  });

  it('sends nothing on a topic that is not switched on, or with no topic', () => {
    expect(decide(draft(), { topic: 'greeting' })).toEqual({
      send: false,
      reason: 'topic_off',
    });
    expect(decide(draft(), { topic: null })).toEqual({
      send: false,
      reason: 'topic_off',
    });
    expect(decide(draft(), { topic: 'refunds' })).toEqual({
      send: false,
      reason: 'topic_off',
    });
  });

  it('hands every "are you a bot?" question to staff', () => {
    for (const text of [
      'คุยกับบอทอยู่หรือเปล่าคะ',
      'นี่คนจริงไหม',
      'Is this a bot?',
      'are you AI',
      'แชทบอทใช่ไหม',
    ]) {
      expect(decide(draft(), { texts: [text] })).toEqual({
        send: false,
        reason: 'bot_question',
      });
    }
  });

  it('keeps the whole chat with staff once a bot question was asked earlier', () => {
    expect(
      decide(draft(), { texts: ['นี่บอทหรือเปล่า', 'โหลดแอปที่ไหนคะ'] }),
    ).toEqual({ send: false, reason: 'bot_question' });
  });

  it('never sends a handoff, a clarifying question or a no-reply', () => {
    const handoff: DraftOutcome = {
      kind: 'handoff',
      reason: 'budget_spent',
      detail: null,
      lookupsUsed: [],
      costUsd: 0,
    };
    expect(decide(handoff)).toEqual({ send: false, reason: 'not_a_draft' });
    expect(decide(draft({ decision: 'clarify' }))).toEqual({
      send: false,
      reason: 'not_a_reply',
    });
    expect(decide(draft({ decision: 'no_reply', bubbles: [] }))).toEqual({
      send: false,
      reason: 'not_a_reply',
    });
    expect(
      decide(
        draft({
          handoff: { reason: 'x', priority: 'normal', summary_for_staff: 'x' },
        }),
      ),
    ).toEqual({ send: false, reason: 'handoff' });
  });

  it('sends only when the AI is sure and asked staff to re-check nothing', () => {
    expect(decide(draft({ confidence: 'medium' }))).toEqual({
      send: false,
      reason: 'not_sure',
    });
    expect(decide(draft({ recheck: ['withdraw-fee'] }))).toEqual({
      send: false,
      reason: 'recheck',
    });
  });

  it('sends nothing without words', () => {
    expect(decide(draft({ bubbles: ['  ', ''] }))).toEqual({
      send: false,
      reason: 'no_words',
    });
  });
  it('hands "are you human?" in any wording to staff', () => {
    for (const text of [
      'are you human?',
      'Am I talking to a real person',
      'คุณเป็นมนุษย์ไหมคะ',
      'ใช่คนตอบไหม',
      'เป็นคนหรือเปล่าคะ',
      'แอดมินคนมั้ย',
    ]) {
      expect(decide(draft(), { texts: [text] })).toEqual({
        send: false,
        reason: 'bot_question',
      });
    }
  });

  it('never sends a reply that says it is a person', () => {
    for (const bubble of [
      'แอดมินเป็นคนจริงๆค่ะ',
      'ไม่ใช่บอทนะคะ',
      "I'm a real person",
    ]) {
      expect(decide(draft({ bubbles: [bubble] }))).toEqual({
        send: false,
        reason: 'human_claim',
      });
    }
  });

  it('sends at most 3 bubbles, and never more than LINE takes in one call', () => {
    expect(decide(draft({ bubbles: ['a', 'b', 'c'], sticker: true }))).toEqual({
      send: true,
    });
    expect(decide(draft({ bubbles: ['a', 'b', 'c', 'd'] }))).toEqual({
      send: false,
      reason: 'too_many_messages',
    });
    expect(
      decide(draft({ bubbles: ['a', 'b', 'c', 'd', 'e'], sticker: true })),
    ).toEqual({ send: false, reason: 'too_many_messages' });
  });

  it('uses a topic only when it was tagged on the message being answered', () => {
    const outcome = draft();
    expect(
      autoSendDecision(
        {
          outcome,
          messageId: 'm3',
          topic: { messageId: 'm1', value: 'withdraw_min_fee' },
          customerTexts: ['ถอนขั้นต่ำเท่าไหร่', 'ขอคืนเงินค่ะ'],
        },
        ON,
      ),
    ).toEqual({ send: false, reason: 'topic_off' });
  });
});
