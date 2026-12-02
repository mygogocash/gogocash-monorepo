import { adminV2SupportAiDraftText } from '@gogocash/contracts';

import {
  adminDraftView,
  aiChannel,
  SUPPORT_AI_TRANSCRIPT_TURNS,
  transcriptForAi,
  type InboxMessageForAi,
} from './support-ai-inbox';
import type { StoredSupportAiDraft } from './support-ai-store.port';

function msg(
  id: string,
  direction: 'inbound' | 'outbound',
  body: string,
  over: Partial<InboxMessageForAi> = {},
): InboxMessageForAi {
  return { id, direction, body, kind: 'text', deliveryState: 'sent', ...over };
}

describe('support AI inbox helpers', () => {
  it('answers the newest customer text, with the delivered turns before it', () => {
    expect(
      transcriptForAi([
        msg('1', 'inbound', ' ถอนเงินกี่วันคะ '),
        msg('2', 'outbound', 'ภายใน 3–5 วันทำการค่ะ'),
        msg('3', 'outbound', 'failed send', { deliveryState: 'failed' }),
        msg('4', 'outbound', 'pending send', { deliveryState: 'pending' }),
        msg('5', 'inbound', 'topic', { kind: 'topic' }),
        msg('6', 'inbound', '   '),
        msg('7', 'inbound', 'ยังไม่ได้เลยค่ะ'),
        msg('8', 'outbound', 'auto', { kind: 'auto_reply' }),
      ]),
    ).toEqual({
      messageId: '7',
      transcript: [
        { role: 'customer', text: 'ถอนเงินกี่วันคะ' },
        { role: 'admin', text: 'ภายใน 3–5 วันทำการค่ะ' },
        { role: 'customer', text: 'ยังไม่ได้เลยค่ะ' },
      ],
    });
  });

  it('drafts for the last customer message even after a staff reply', () => {
    const asked = transcriptForAi([
      msg('1', 'inbound', 'hi'),
      msg('2', 'outbound', 'hello'),
    ]);
    expect(asked?.messageId).toBe('1');
    expect(asked?.transcript).toEqual([{ role: 'customer', text: 'hi' }]);
  });

  it('has nothing to answer without customer text', () => {
    expect(transcriptForAi([])).toBeNull();
    expect(
      transcriptForAi([
        msg('1', 'outbound', 'hello'),
        msg('2', 'inbound', 'x', { kind: 'system' }),
      ]),
    ).toBeNull();
  });

  it('keeps the last turns only and cuts a very long message', () => {
    const many = Array.from(
      { length: SUPPORT_AI_TRANSCRIPT_TURNS + 5 },
      (_, i) =>
        msg(
          String(i),
          'inbound',
          i === SUPPORT_AI_TRANSCRIPT_TURNS + 4 ? 'x'.repeat(5000) : `m${i}`,
        ),
    );
    const asked = transcriptForAi(many);
    expect(asked?.transcript).toHaveLength(SUPPORT_AI_TRANSCRIPT_TURNS);
    expect(asked?.transcript[0].text).toBe('m5');
    expect(
      asked?.transcript[SUPPORT_AI_TRANSCRIPT_TURNS - 1]?.text,
    ).toHaveLength(2000);
  });

  it('names the channels as the AI knows them', () => {
    expect(aiChannel('line_oa')).toBe('line');
    expect(aiChannel('messenger')).toBe('messenger');
    expect(aiChannel('in_app')).toBe('in_app');
  });

  it('shows staff the draft, never its cost or expiry', () => {
    const stored: StoredSupportAiDraft = {
      thread_id: 't1',
      message_id: 'm1',
      kind: 'draft',
      decision: 'reply',
      bubbles: ['สวัสดีค่ะ', 'ถอนภายใน 3–5 วันทำการค่ะ'],
      sticker: true,
      handoff_reason: null,
      handoff_priority: null,
      summary_for_staff: null,
      recheck: ['withdraw-time'],
      confidence: 'high',
      lookups_used: ['get_current_facts'],
      cost_micros: 7000,
      created_at: new Date('2026-12-02T03:00:00Z'),
      expire_at: new Date('2027-03-02T03:00:00Z'),
    };
    const view = adminDraftView(stored);
    expect(view).toEqual({
      messageId: 'm1',
      kind: 'draft',
      decision: 'reply',
      bubbles: ['สวัสดีค่ะ', 'ถอนภายใน 3–5 วันทำการค่ะ'],
      sticker: true,
      handoffReason: null,
      handoffPriority: null,
      summaryForStaff: null,
      recheck: ['withdraw-time'],
      confidence: 'high',
      lookupsUsed: ['get_current_facts'],
      createdAt: '2026-12-02T03:00:00.000Z',
    });
    expect(adminV2SupportAiDraftText(view)).toBe(
      'สวัสดีค่ะ\n\nถอนภายใน 3–5 วันทำการค่ะ',
    );
  });
});
