import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  NewSupportAiDraft,
  SupportAiStorePort,
} from './support-ai-store.port';

/**
 * The contract every `SupportAiStorePort` adapter keeps. The MongoDB and
 * PostgreSQL adapters run the same suite, so the two cannot drift.
 */
export interface SupportAiStoreContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportAiStorePort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Stored drafts, read outside the port, as `{thread_id, message_id}`. */
  storedDraftKeys(): Promise<Array<{ thread_id: string; message_id: string }>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportAiStorePort;
}

const T0 = new Date('2026-12-02T03:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function supportAiDraftRow(
  over: Partial<NewSupportAiDraft> = {},
): NewSupportAiDraft {
  return {
    thread_id: 'thread-a',
    message_id: 'msg-1',
    kind: 'draft',
    decision: 'reply',
    bubbles: ['สวัสดีค่ะ', 'ถอนเงินภายใน 3–5 วันทำการค่ะ'],
    sticker: false,
    handoff_reason: null,
    handoff_priority: null,
    summary_for_staff: null,
    recheck: ['withdraw-time'],
    confidence: 'high',
    lookups_used: ['get_current_facts'],
    cost_micros: 7000,
    created_at: T0,
    expire_at: new Date(T0.getTime() + 90 * DAY),
    ...over,
  };
}

export function describeSupportAiStorePortContract(
  name: string,
  harness: () => SupportAiStoreContractHarness,
): void {
  describe(`SupportAiStorePort contract: ${name}`, () => {
    let h: SupportAiStoreContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('stores a draft and reads it back whole, as a plain row', async () => {
      const row = supportAiDraftRow();
      await expect(h.port().recordDraft(row)).resolves.toBe('stored');
      const read = await h.port().latestDraft('thread-a', T0);
      expectPlainRow(read);
      expect(read).toEqual(row);
    });

    it('keeps a handoff with its nulls and empty arrays', async () => {
      const row = supportAiDraftRow({
        kind: 'handoff',
        decision: null,
        bubbles: [],
        sticker: false,
        handoff_reason: 'lookup_error',
        handoff_priority: 'high',
        summary_for_staff: 'ลูกค้าถามยอดถอน แต่ดึงข้อมูลไม่ได้',
        recheck: [],
        confidence: null,
        lookups_used: [],
        cost_micros: 0,
      });
      await h.port().recordDraft(row);
      await expect(h.port().latestDraft('thread-a', T0)).resolves.toEqual(row);
    });

    it('refuses a second draft for the same message and keeps the first', async () => {
      await h.port().recordDraft(supportAiDraftRow());
      await expect(
        h.port().recordDraft(supportAiDraftRow({ bubbles: ['other'] })),
      ).resolves.toBe('duplicate');
      expect(await h.storedDraftKeys()).toEqual([
        { thread_id: 'thread-a', message_id: 'msg-1' },
      ]);
      expect((await h.port().latestDraft('thread-a', T0))?.bubbles).toEqual(
        supportAiDraftRow().bubbles,
      );
    });

    it("reads the thread's newest draft only, the last stored on a tie", async () => {
      const port = h.port();
      await port.recordDraft(
        supportAiDraftRow({ thread_id: 'thread-b', message_id: 'x' }),
      );
      await port.recordDraft(
        supportAiDraftRow({
          message_id: 'old',
          created_at: new Date(T0.getTime() - DAY),
        }),
      );
      await port.recordDraft(supportAiDraftRow({ message_id: 'tie-1' }));
      await port.recordDraft(supportAiDraftRow({ message_id: 'tie-2' }));
      expect((await port.latestDraft('thread-a', T0))?.message_id).toBe(
        'tie-2',
      );
      await expect(port.latestDraft('thread-none', T0)).resolves.toBeNull();
    });

    it('hides and deletes expired drafts', async () => {
      const port = h.port();
      await port.recordDraft(
        supportAiDraftRow({
          message_id: 'gone',
          expire_at: new Date(T0.getTime() + DAY),
        }),
      );
      await port.recordDraft(
        supportAiDraftRow({
          message_id: 'kept',
          created_at: new Date(T0.getTime() - DAY),
        }),
      );
      const later = new Date(T0.getTime() + DAY);
      expect((await port.latestDraft('thread-a', later))?.message_id).toBe(
        'kept',
      );
      await expect(port.deleteExpiredDrafts(later)).resolves.toBe(1);
      expect(await h.storedDraftKeys()).toEqual([
        { thread_id: 'thread-a', message_id: 'kept' },
      ]);
    });

    it('adds spend per month, starting from zero', async () => {
      const port = h.port();
      await expect(port.monthSpendMicros('2026-12')).resolves.toBe(0);
      await port.addSpendMicros('2026-12', 7000);
      await port.addSpendMicros('2026-12', 3001);
      await port.addSpendMicros('2027-01', 5);
      await expect(port.monthSpendMicros('2026-12')).resolves.toBe(10001);
      await expect(port.monthSpendMicros('2027-01')).resolves.toBe(5);
    });

    it('loses no spend when calls add at the same time', async () => {
      const port = h.port();
      await Promise.all(
        Array.from({ length: 10 }, () => port.addSpendMicros('2026-12', 100)),
      );
      await expect(port.monthSpendMicros('2026-12')).resolves.toBe(1000);
    });

    it('lets a failing store fail', async () => {
      // Rows first, so a store that fails per row has one to fail on.
      await h.port().recordDraft(supportAiDraftRow());
      await h.port().addSpendMicros('2026-12', 1);
      const broken = h.brokenPort();
      await expect(broken.latestDraft('thread-a', T0)).rejects.toThrow();
      await expect(broken.monthSpendMicros('2026-12')).rejects.toThrow();
      await expect(
        broken.recordDraft(supportAiDraftRow({ message_id: 'msg-2' })),
      ).rejects.toThrow();
      await expect(broken.addSpendMicros('2026-12', 1)).rejects.toThrow();
    });
  });
}
