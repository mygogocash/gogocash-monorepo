import {
  parseSupportLastMessageAtBackfillOptions,
  resolveSupportThreadLastMessageAt,
  supportLastMessageAtBackfillFilter,
  supportLastMessageAtOutboundFilter,
} from '../../scripts/migrate-support-thread-last-message-at';

/**
 * S4 §5.8 — owner-run backfill (Gate 2). Pins the silent-failure parts:
 * dry-run default, the resumable selection filter, and the value rule.
 */
describe('support_threads.last_message_at backfill', () => {
  it('is a dry run unless --apply is passed, and --dry-run always wins', () => {
    expect(parseSupportLastMessageAtBackfillOptions([])).toEqual({
      apply: false,
    });
    expect(parseSupportLastMessageAtBackfillOptions(['--apply'])).toEqual({
      apply: true,
    });
    expect(
      parseSupportLastMessageAtBackfillOptions(['--apply', '--dry-run']),
    ).toEqual({ apply: false });
  });

  it('selects only rows still missing last_message_at (resumable)', () => {
    expect(supportLastMessageAtBackfillFilter()).toEqual({
      last_message_at: null,
    });
  });

  it('counts only delivered outbound rows (pending/failed claims are not activity)', () => {
    const threadId = 'thread-id-placeholder';
    expect(supportLastMessageAtOutboundFilter(threadId)).toEqual({
      thread_id: threadId,
      direction: 'outbound',
      delivery_state: { $nin: ['pending', 'failed'] },
    });
  });

  it('takes the later of last inbound and last outbound', () => {
    const inbound = new Date('2026-09-01T00:00:00Z');
    const outbound = new Date('2026-09-02T00:00:00Z');
    expect(resolveSupportThreadLastMessageAt(inbound, outbound)).toEqual(
      outbound,
    );
    expect(resolveSupportThreadLastMessageAt(outbound, inbound)).toEqual(
      outbound,
    );
    expect(resolveSupportThreadLastMessageAt(inbound, null)).toEqual(inbound);
    expect(resolveSupportThreadLastMessageAt(null, outbound)).toEqual(outbound);
    expect(resolveSupportThreadLastMessageAt(null, null)).toBeNull();
  });
});
