import type {
  SupportInboxSendPort,
  SupportPendingClaim,
  SupportReplyNote,
} from './support-inbox-send.port';

/**
 * The contract every `SupportInboxSendPort` adapter keeps (#6468 Part 9a).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 * Data is synthetic. Another member's row is stored beside every read and
 * write, and it must stay unseen or unchanged. That twin is stored BEFORE
 * its target: none of these calls sends a sort, the fake returns the first
 * match, and a MongoDB collection scan returns insertion order, so a call
 * that drops a predicate reaches the twin first and fails by its answer.
 */
export interface SupportInboxSendContractHarness {
  port(): SupportInboxSendPort;
  reset(): Promise<void>;
  storeThread(row: StoredThread): Promise<void>;
  storeMessage(row: StoredMessage): Promise<void>;
  storedThreads(): Promise<Array<Record<string, unknown>>>;
  storedMessages(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportInboxSendPort;
}

type StoredThread = {
  _id: string;
  channel: string;
  channel_user_id: string;
  status: string;
  last_inbound_at: Date | null;
  last_message_at?: Date;
  retain_until?: Date;
  updatedAt?: Date;
};

type StoredMessage = {
  _id: string;
  thread_id: string;
  channel: string;
  provider_message_id: string;
  direction: string;
  body: string;
  delivery_state?: string;
  provider_retry_key?: string;
  sent_by_admin_id?: string | null;
  delivery_kind?: string;
};

const THREAD = '64b100000000000000000001';
const OTHER_THREAD = '64b100000000000000000002';
const ABSENT_THREAD = '64b100000000000000000099';
const MESSAGE = '64b200000000000000000001';
const OTHER_MESSAGE = '64b200000000000000000002';
const KEY = 'out:64b100000000000000000001:11111111-1111-4111-8111-111111111111';
const OTHER_KEY =
  'out:64b100000000000000000001:22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const EARLIER = new Date('2026-11-14T05:00:00.000Z');
const LATER = new Date('2026-11-16T05:00:00.000Z');
const RETAIN = new Date('2028-11-15T05:00:00.000Z');

function thread(id: string, over: Partial<StoredThread> = {}): StoredThread {
  return {
    _id: id,
    channel: 'in_app',
    channel_user_id:
      id === THREAD ? '64b0000000000000000000a1' : '64b0000000000000000000a2',
    status: 'open',
    last_inbound_at: EARLIER,
    last_message_at: EARLIER,
    retain_until: EARLIER,
    ...over,
  };
}

function message(id: string, over: Partial<StoredMessage> = {}): StoredMessage {
  return {
    _id: id,
    thread_id: id === OTHER_MESSAGE ? OTHER_THREAD : THREAD,
    channel: 'in_app',
    provider_message_id: id === OTHER_MESSAGE ? OTHER_KEY : KEY,
    direction: 'outbound',
    body: 'made up reply',
    delivery_state: 'pending',
    provider_retry_key: '00000000-0000-4000-8000-000000000001',
    sent_by_admin_id: 'recorder-admin',
    delivery_kind: 'in_app',
    ...over,
  };
}

function pending(over: Partial<SupportPendingClaim> = {}): SupportPendingClaim {
  return {
    threadId: THREAD,
    channel: 'in_app',
    providerMessageId: KEY,
    body: 'made up reply',
    actorId: 'recorder-admin',
    deliveryKind: 'in_app',
    retryKey: '00000000-0000-4000-8000-000000000009',
    ...over,
  };
}

function note(over: Partial<SupportReplyNote> = {}): SupportReplyNote {
  return {
    threadId: THREAD,
    now: NOW,
    retainUntil: RETAIN,
    status: 'open',
    lastInboundAt: EARLIER,
    ...over,
  };
}

function byId(
  rows: Array<Record<string, unknown>>,
  id: string,
): Record<string, unknown> {
  const row = rows.find((item) => item._id === id);
  if (!row) throw new Error(`missing row ${id}`);
  return row;
}

/**
 * Runs `body` with only `Date` faked at `at` (see `fakeDateAt`), and puts the
 * real clock back after, whatever `body` does.
 */
async function atDate<T>(at: Date, body: () => Promise<T>): Promise<T> {
  fakeDateAt(at);
  try {
    return await body();
  } finally {
    jest.useRealTimers();
  }
}

/** Only `Date` is faked, at `at`: the driver's timers run as usual. */
function fakeDateAt(at: Date): void {
  jest.useFakeTimers({
    now: at,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

export function describeSupportInboxSendPortContract(
  name: string,
  harness: () => SupportInboxSendContractHarness,
): void {
  describe(`SupportInboxSendPort contract (${name})`, () => {
    let box: SupportInboxSendContractHarness;

    beforeEach(async () => {
      box = harness();
      await box.reset();
    });

    it('finds no claim when the key is missing', async () => {
      await box.storeMessage(message(MESSAGE));
      await expect(
        box.port().findClaim('in_app', 'out:missing'),
      ).resolves.toBeNull();
    });

    it('returns only the fields the service reads, and a same key on another channel stays unseen', async () => {
      // Stored first, so a lookup that drops `channel` finds this twin.
      await box.storeMessage(
        message(OTHER_MESSAGE, {
          channel: 'line_oa',
          provider_message_id: KEY,
          thread_id: OTHER_THREAD,
          body: 'made up other member',
        }),
      );
      await box.storeMessage(message(MESSAGE));
      const found = await box.port().findClaim('in_app', KEY);
      expect(found).toEqual({
        id: MESSAGE,
        threadId: THREAD,
        providerMessageId: KEY,
        providerRetryKey: '00000000-0000-4000-8000-000000000001',
        direction: 'outbound',
        body: 'made up reply',
        deliveryState: 'pending',
        deliveryKind: 'in_app',
      });
      expect(Object.keys(found ?? {}).sort()).toEqual([
        'body',
        'deliveryKind',
        'deliveryState',
        'direction',
        'id',
        'providerMessageId',
        'providerRetryKey',
        'threadId',
      ]);
    });

    it('a same channel with a different key is not the claim', async () => {
      await box.storeMessage(
        message(MESSAGE, { provider_message_id: OTHER_KEY }),
      );
      await expect(box.port().findClaim('in_app', KEY)).resolves.toBeNull();
    });

    it('answers the delivery kind the row was claimed with, and null for a row that has none', async () => {
      await box.storeMessage(message(MESSAGE, { delivery_kind: 'line_push' }));
      const found = await box.port().findClaim('in_app', KEY);
      expect(found?.deliveryKind).toBe('line_push');

      const legacy = message(MESSAGE);
      delete legacy.delivery_kind;
      await box.reset();
      await box.storeMessage(legacy);
      const old = await box.port().findClaim('in_app', KEY);
      expect(old?.deliveryKind).toBeNull();
    });

    it('a legacy claim with no delivery state and no version answers a null state', async () => {
      const row = message(MESSAGE);
      delete row.delivery_state;
      await box.storeMessage(row);
      const found = await box.port().findClaim('in_app', KEY);
      expect(found?.deliveryState).toBeNull();
    });

    it('holds the chat and leaves another chat alone, and a missing chat is false', async () => {
      await box.storeThread(thread(OTHER_THREAD));
      await box.storeThread(thread(THREAD));
      await expect(box.port().holdThread(THREAD, RETAIN)).resolves.toBe(true);
      await expect(box.port().holdThread(ABSENT_THREAD, RETAIN)).resolves.toBe(
        false,
      );
      const rows = await box.storedThreads();
      expect(byId(rows, THREAD).retain_until).toEqual(RETAIN);
      expect(byId(rows, OTHER_THREAD).retain_until).toEqual(EARLIER);
      expect(byId(rows, THREAD).status).toBe('open');
    });

    it('a hold that changes nothing still answers true for an existing chat, and does not move retain_until backward', async () => {
      // Mongoose sets updatedAt from the clock on every update. With the
      // clock at the stored updatedAt the hold changes no value at all, so
      // only the matched count, not the modified count, says the chat exists.
      await atDate(NOW, async () => {
        await box.storeThread(
          thread(THREAD, { retain_until: LATER, updatedAt: NOW }),
        );
        await expect(box.port().holdThread(THREAD, NOW)).resolves.toBe(true);
      });
      const rows = await box.storedThreads();
      expect(byId(rows, THREAD).retain_until).toEqual(LATER);
      expect(byId(rows, THREAD).updatedAt).toEqual(NOW);
    });

    it('inserts a pending claim, and a second insert of the same key is a duplicate with one row', async () => {
      await box.storeThread(thread(THREAD));
      const first = await box.port().insertPendingClaim(pending());
      const second = await box.port().insertPendingClaim(pending());
      expect(first.outcome).toBe('inserted');
      if (first.outcome === 'inserted') {
        expect(first.row.deliveryState).toBe('pending');
        expect(first.row.providerRetryKey).toBe(
          '00000000-0000-4000-8000-000000000009',
        );
        expect(first.row.body).toBe('made up reply');
      }
      expect(second).toEqual({ outcome: 'duplicate' });
      const rows = await box.storedMessages();
      expect(
        rows.filter((row) => row.provider_message_id === KEY),
      ).toHaveLength(1);
    });

    it('two inserts of one key at once store one row, and each caller gets inserted or duplicate', async () => {
      await box.storeThread(thread(THREAD));
      const both = await Promise.all([
        box.port().insertPendingClaim(pending()),
        box.port().insertPendingClaim(pending()),
      ]);
      const outcomes = both.map((item) => item.outcome).sort();
      expect(outcomes).toEqual(['duplicate', 'inserted']);
      const rows = await box.storedMessages();
      expect(
        rows.filter((row) => row.provider_message_id === KEY),
      ).toHaveLength(1);
    });

    it('a store failure on the insert is rethrown and is not reported as a duplicate', async () => {
      await expect(
        box.brokenPort().insertPendingClaim(pending()),
      ).rejects.toThrow();
      await expect(box.storedMessages()).resolves.toEqual([]);
    });

    it('reclaims a failed claim, mints a retry key only when asked, and leaves another failed row', async () => {
      // Stored first, so a reclaim that drops `_id` takes this failed row.
      await box.storeMessage(
        message(OTHER_MESSAGE, {
          delivery_state: 'failed',
          provider_message_id: OTHER_KEY,
        }),
      );
      await box.storeMessage(
        message(MESSAGE, {
          delivery_state: 'failed',
          provider_retry_key: undefined,
        }),
      );
      const reclaimed = await box.port().reclaimFailedClaim({
        messageId: MESSAGE,
        actorId: 'other-admin',
        retryKey: '00000000-0000-4000-8000-000000000010',
      });
      expect(reclaimed?.id).toBe(MESSAGE);
      expect(reclaimed?.deliveryState).toBe('pending');
      expect(reclaimed?.providerRetryKey).toBe(
        '00000000-0000-4000-8000-000000000010',
      );
      const rows = await box.storedMessages();
      expect(byId(rows, MESSAGE)).toMatchObject({
        delivery_state: 'pending',
        sent_by_admin_id: 'other-admin',
        provider_retry_key: '00000000-0000-4000-8000-000000000010',
      });
      expect(byId(rows, OTHER_MESSAGE)).toMatchObject({
        delivery_state: 'failed',
        sent_by_admin_id: 'recorder-admin',
        provider_retry_key: '00000000-0000-4000-8000-000000000001',
      });
    });

    it('a reclaim that already has a retry key does not replace it', async () => {
      await box.storeMessage(message(MESSAGE, { delivery_state: 'failed' }));
      const reclaimed = await box.port().reclaimFailedClaim({
        messageId: MESSAGE,
        actorId: 'other-admin',
        retryKey: null,
      });
      expect(reclaimed?.providerRetryKey).toBe(
        '00000000-0000-4000-8000-000000000001',
      );
    });

    it('a reclaim loses when the row is no longer failed, and the row stays', async () => {
      await box.storeMessage(message(MESSAGE, { delivery_state: 'sent' }));
      await expect(
        box.port().reclaimFailedClaim({
          messageId: MESSAGE,
          actorId: 'other-admin',
          retryKey: null,
        }),
      ).resolves.toBeNull();
      const rows = await box.storedMessages();
      expect(byId(rows, MESSAGE).delivery_state).toBe('sent');
    });

    it('a reclaim loses when a concurrent retry left the row pending, and the row stays', async () => {
      await box.storeMessage(message(MESSAGE, { delivery_state: 'pending' }));
      await expect(
        box.port().reclaimFailedClaim({
          messageId: MESSAGE,
          actorId: 'other-admin',
          retryKey: '00000000-0000-4000-8000-000000000010',
        }),
      ).resolves.toBeNull();
      const rows = await box.storedMessages();
      expect(byId(rows, MESSAGE)).toMatchObject({
        delivery_state: 'pending',
        sent_by_admin_id: 'recorder-admin',
        provider_retry_key: '00000000-0000-4000-8000-000000000001',
      });
    });

    it('a reclaim loses when the row has no delivery state, and the row stays', async () => {
      const row = message(MESSAGE);
      delete row.delivery_state;
      await box.storeMessage(row);
      await expect(
        box.port().reclaimFailedClaim({
          messageId: MESSAGE,
          actorId: 'other-admin',
          retryKey: '00000000-0000-4000-8000-000000000010',
        }),
      ).resolves.toBeNull();
      const rows = await box.storedMessages();
      expect(byId(rows, MESSAGE).delivery_state).toBeUndefined();
      expect(byId(rows, MESSAGE).sent_by_admin_id).toBe('recorder-admin');
    });

    it('marks the claim sent, and a visible time is stored as the create time', async () => {
      // Stored first, so a mark that drops `_id` writes this row.
      await box.storeMessage(message(OTHER_MESSAGE));
      await box.storeMessage(message(MESSAGE));
      await box.port().markClaimState({
        messageId: MESSAGE,
        state: 'sent',
        visibleAt: NOW,
      });
      const rows = await box.storedMessages();
      expect(byId(rows, MESSAGE).delivery_state).toBe('sent');
      expect(byId(rows, MESSAGE).createdAt).toEqual(NOW);
      expect(byId(rows, OTHER_MESSAGE).delivery_state).toBe('pending');
    });

    it('a mark without a visible time does not write a create time', async () => {
      await box.storeMessage(message(MESSAGE));
      await box.port().markClaimState({
        messageId: MESSAGE,
        state: 'failed',
        visibleAt: null,
      });
      const rows = await box.storedMessages();
      expect(byId(rows, MESSAGE).delivery_state).toBe('failed');
      expect(byId(rows, MESSAGE).createdAt).toBeUndefined();
    });

    it('notes the reply on the chat, and a chat with the same status and inbound time is left', async () => {
      // Stored first, so either write that drops `_id` changes this chat.
      await box.storeThread(thread(OTHER_THREAD));
      await box.storeThread(thread(THREAD));
      await box.port().noteReplyOnThread(note());
      const rows = await box.storedThreads();
      expect(byId(rows, THREAD).status).toBe('waiting_customer');
      expect(byId(rows, THREAD).last_message_at).toEqual(NOW);
      expect(byId(rows, THREAD).retain_until).toEqual(RETAIN);
      expect(byId(rows, OTHER_THREAD).status).toBe('open');
      expect(byId(rows, OTHER_THREAD).last_message_at).toEqual(EARLIER);
      expect(byId(rows, OTHER_THREAD).retain_until).toEqual(EARLIER);
    });

    it('the status write does not run when the chat status no longer matches', async () => {
      await box.storeThread(thread(THREAD, { status: 'closed' }));
      await box.port().noteReplyOnThread(note({ status: 'open' }));
      const rows = await box.storedThreads();
      expect(byId(rows, THREAD).status).toBe('closed');
      expect(byId(rows, THREAD).last_message_at).toEqual(NOW);
    });

    it('the status write does not run when the last inbound time no longer matches', async () => {
      await box.storeThread(thread(THREAD, { last_inbound_at: LATER }));
      await box.port().noteReplyOnThread(note({ lastInboundAt: EARLIER }));
      const rows = await box.storedThreads();
      expect(byId(rows, THREAD).status).toBe('open');
      expect(byId(rows, THREAD).last_message_at).toEqual(NOW);
    });

    it('a bad id is refused and matches nothing', async () => {
      await box.storeThread(thread(THREAD));
      await expect(
        box.port().holdThread('not-an-id', RETAIN),
      ).rejects.toThrow();
      const rows = await box.storedThreads();
      expect(byId(rows, THREAD).retain_until).toEqual(EARLIER);
    });

    it('a store that is down rejects the read and each write, and nothing is stored', async () => {
      const broken = box.brokenPort();
      await expect(broken.findClaim('in_app', KEY)).rejects.toThrow();
      await expect(broken.holdThread(THREAD, RETAIN)).rejects.toThrow();
      await expect(broken.insertPendingClaim(pending())).rejects.toThrow();
      await expect(
        broken.reclaimFailedClaim({
          messageId: MESSAGE,
          actorId: 'recorder-admin',
          retryKey: null,
        }),
      ).rejects.toThrow();
      await expect(
        broken.markClaimState({
          messageId: MESSAGE,
          state: 'sent',
          visibleAt: null,
        }),
      ).rejects.toThrow();
      await expect(broken.noteReplyOnThread(note())).rejects.toThrow();
      await expect(box.storedThreads()).resolves.toEqual([]);
      await expect(box.storedMessages()).resolves.toEqual([]);
    });
  });
}
