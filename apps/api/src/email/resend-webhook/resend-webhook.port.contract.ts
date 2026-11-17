import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  NewResendWebhookEvent,
  ResendWebhookPort,
} from './resend-webhook.port';

/** One index as the store lists it, reduced to what the route relies on. */
export type ContractIndex = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  /** The seconds after which a row expires, when the index expires rows. */
  ttlSeconds?: number;
};

/**
 * The contract every `ResendWebhookPort` adapter keeps (#6400 Part 3). The
 * MongoDB adapter runs it now; a later adapter runs the same suite, so the
 * two cannot drift. Data is synthetic.
 */
export interface ResendWebhookContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): ResendWebhookPort;
  /** Empties the inbox and drops every index but `_id` on it and both ledgers. */
  reset(): Promise<void>;
  /** Every inbox row, read outside the port, without store-only fields. */
  storedEvents(): Promise<Array<Record<string, unknown>>>;
  /** Writes an inbox row exactly as given, outside the port. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** The indexes now on the inbox and on each email ledger. */
  indexes(): Promise<{
    inbox: ContractIndex[];
    notificationLedger: ContractIndex[];
    opsAlertLedger: ContractIndex[];
  }>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ResendWebhookPort;
}

const OCCURRED = new Date('2026-11-07T01:02:00.000Z');
const THIRTY_FIVE_DAYS = 35 * 24 * 60 * 60;

function event(overrides: Partial<NewResendWebhookEvent> = {}) {
  return {
    webhook_id: 'msg_contract_1',
    event_type: 'email.bounced',
    provider_message_id: 'em-contract-1',
    occurred_at: OCCURRED,
    outcome: 'notification' as const,
    tag_event: 'withdrawal-paid',
    tag_category: 'money',
    ...overrides,
  };
}

const byName = (rows: ContractIndex[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name));

export function describeResendWebhookPortContract(
  name: string,
  harness: () => ResendWebhookContractHarness,
): void {
  describe(`ResendWebhookPort contract: ${name}`, () => {
    let h: ResendWebhookContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('ensureStorage', () => {
      const expected = async () => ({
        inbox: [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'createdAt_1',
            key: { createdAt: 1 },
            ttlSeconds: THIRTY_FIVE_DAYS,
          },
          { name: 'webhook_id_1', key: { webhook_id: 1 }, unique: true },
        ],
        notificationLedger: [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'provider_message_id_1',
            key: { provider_message_id: 1 },
            sparse: true,
          },
        ],
        opsAlertLedger: [
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'provider_message_id_1',
            key: { provider_message_id: 1 },
            sparse: true,
          },
        ],
      });
      const built = async () => {
        const all = await h.indexes();
        return {
          inbox: byName(all.inbox),
          notificationLedger: byName(all.notificationLedger),
          opsAlertLedger: byName(all.opsAlertLedger),
        };
      };

      it('builds the inbox indexes and the lookup on both ledgers, with the names, keys, uniqueness and 35 day expiry the route always built', async () => {
        await h.port().ensureStorage();
        expect(await built()).toEqual(await expected());
      });

      it('is safe to call again and leaves the same indexes', async () => {
        await h.port().ensureStorage();
        await h.port().ensureStorage();
        expect(await built()).toEqual(await expected());
      });
    });

    describe('findByWebhookId', () => {
      it('answers null when the event was never recorded', async () => {
        await expect(h.port().findByWebhookId('msg_none')).resolves.toBeNull();
      });

      it('answers the stored row as a plain row, without filling a field it lacks', async () => {
        await h.storeRaw({
          webhook_id: 'msg_raw',
          event_type: 'email.delivered',
          occurred_at: OCCURRED,
          outcome: 'unmatched',
        });
        const row = await h.port().findByWebhookId('msg_raw');
        expectPlainRow(row);
        expect(row).toMatchObject({
          webhook_id: 'msg_raw',
          event_type: 'email.delivered',
          occurred_at: OCCURRED,
          outcome: 'unmatched',
        });
        expect(row).not.toHaveProperty('provider_message_id');
        expect(row).not.toHaveProperty('tag_event');
      });

      it('finds an event only by its own webhook id', async () => {
        await h.port().ensureStorage();
        await h.port().insertOnce(event({ webhook_id: 'msg_a' }));
        await expect(h.port().findByWebhookId('msg_b')).resolves.toBeNull();
        await expect(h.port().findByWebhookId('msg_a')).resolves.toMatchObject({
          webhook_id: 'msg_a',
        });
      });
    });

    describe('insertOnce', () => {
      beforeEach(async () => {
        await h.port().ensureStorage();
      });

      it('records the event and answers created, adding both times', async () => {
        await expect(h.port().insertOnce(event())).resolves.toEqual({
          created: true,
        });
        const [row, ...rest] = await h.storedEvents();
        expect(rest).toEqual([]);
        expect(row).toEqual({
          ...event(),
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        });
        const read = await h.port().findByWebhookId('msg_contract_1');
        expectPlainRow(read);
        expect(read).toMatchObject(event());
      });

      it('stores no optional field the event did not carry', async () => {
        await h.port().insertOnce({
          webhook_id: 'msg_bare',
          event_type: 'email.delivered',
          occurred_at: OCCURRED,
          outcome: 'unmatched',
        });
        const [row] = await h.storedEvents();
        expect(Object.keys(row).sort()).toEqual([
          'createdAt',
          'event_type',
          'occurred_at',
          'outcome',
          'updatedAt',
          'webhook_id',
        ]);
      });

      it('answers created false for an event already recorded and keeps the first row', async () => {
        await h.port().insertOnce(event());
        await expect(
          h
            .port()
            .insertOnce(
              event({ outcome: 'unmatched', event_type: 'email.complained' }),
            ),
        ).resolves.toEqual({ created: false });
        const rows = await h.storedEvents();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          outcome: 'notification',
          event_type: 'email.bounced',
        });
      });

      it('with the same event delivered twice at once, one request records it and the other is told it was already recorded', async () => {
        const answers = await Promise.all([
          h.port().insertOnce(event()),
          h.port().insertOnce(event()),
        ]);
        expect(answers.map((a) => a.created).sort()).toEqual([false, true]);
        expect(await h.storedEvents()).toHaveLength(1);
      });

      it('records two different events', async () => {
        await h.port().insertOnce(event({ webhook_id: 'msg_a' }));
        await expect(
          h.port().insertOnce(event({ webhook_id: 'msg_b' })),
        ).resolves.toEqual({ created: true });
        expect(await h.storedEvents()).toHaveLength(2);
      });

      it('throws, and stores nothing, for a row the schema refuses', async () => {
        await expect(
          h.port().insertOnce(event({ outcome: 'bogus' as never })),
        ).rejects.toThrow();
        expect(await h.storedEvents()).toEqual([]);
      });
    });

    describe('a database failure', () => {
      it('makes every method throw, never an empty answer or "already recorded"', async () => {
        const broken = h.brokenPort();
        await expect(broken.ensureStorage()).rejects.toThrow();
        await expect(broken.findByWebhookId('msg_a')).rejects.toThrow();
        await expect(broken.insertOnce(event())).rejects.toThrow();
      });
    });
  });
}
