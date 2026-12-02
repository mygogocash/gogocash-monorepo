import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  NewResendWebhookEvent,
  ResendLedgerOutcome,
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

/** The two email ledgers an outcome can be written to. */
export type ContractLedger = 'notification' | 'ops_alert';

/**
 * The ledger side of the contract (#6400 Part 25a): the outcome writes and
 * the member row read. The MongoDB adapter and the in-memory fake both run
 * it. Data is synthetic.
 */
export interface ResendWebhookLedgerHarness {
  /** A port over the two ledgers the suite empties before each test. */
  port(): ResendWebhookPort;
  /** Empties both ledgers. */
  reset(): Promise<void>;
  /** Writes a ledger row exactly as given, outside the port. */
  storeLedgerRow(
    ledger: ContractLedger,
    row: Record<string, unknown>,
  ): Promise<void>;
  /** Every row of one ledger, read outside the port, in `_id` order. */
  ledgerRows(ledger: ContractLedger): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ResendWebhookPort;
}

const T0 = new Date('2026-11-07T01:02:00.000Z');
const EARLIER = new Date('2026-11-07T01:01:00.000Z');
const LATER = new Date('2026-11-07T01:03:00.000Z');
const OLD_STAMP = new Date('2026-11-07T01:00:00.000Z');
const MEMBER = new Types.ObjectId('6a00000000000000000000a1');

function ledgerRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    event_key: 'withdrawal.paid',
    channel: 'email',
    idempotency_key: `withdrawal.paid:email:${new Types.ObjectId().toHexString()}`,
    status: 'sent',
    provider_message_id: 'em-ledger-1',
    createdAt: OLD_STAMP,
    updatedAt: OLD_STAMP,
    ...overrides,
  };
}

function ledgerRowWithoutStatus() {
  const row: Record<string, unknown> = ledgerRow();
  delete row.status;
  return row;
}

/** The email rows a message id must never match: the id absent, and null. */
const ROWS_WITHOUT_MESSAGE_ID: Array<[string, () => Record<string, unknown>]> =
  [
    [
      'absent',
      () => {
        const row: Record<string, unknown> = ledgerRow();
        delete row.provider_message_id;
        return row;
      },
    ],
    ['null', () => ledgerRow({ provider_message_id: null })],
  ];

const bounced = (
  overrides: Partial<ResendLedgerOutcome> = {},
): ResendLedgerOutcome => ({
  field: 'bounced_at',
  at: T0,
  bounceType: 'Permanent',
  bounceSubType: 'General',
  ...overrides,
});

type OutcomeMethod = 'recordMemberOutcome' | 'recordOpsAlertOutcome';

const OUTCOME_WRITES: Array<[OutcomeMethod, ContractLedger, ContractLedger]> = [
  ['recordMemberOutcome', 'notification', 'ops_alert'],
  ['recordOpsAlertOutcome', 'ops_alert', 'notification'],
];

export function describeResendWebhookLedgerContract(
  name: string,
  harness: () => ResendWebhookLedgerHarness,
): void {
  describe(`ResendWebhookPort ledger contract: ${name}`, () => {
    let h: ResendWebhookLedgerHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe.each(OUTCOME_WRITES)('%s', (method, own, other) => {
      const write = (id: string, outcome: ResendLedgerOutcome) =>
        h.port()[method](id, outcome);

      it('writes the outcome time and each detail given to the email row with that message id, stamps updatedAt, and answers matched', async () => {
        const row = ledgerRow();
        await h.storeLedgerRow(own, row);

        await expect(write('em-ledger-1', bounced())).resolves.toBe('matched');

        const [stored, ...rest] = await h.ledgerRows(own);
        expect(rest).toEqual([]);
        expect(stored).toEqual({
          ...row,
          provider_outcome: {
            bounced_at: T0,
            bounce_type: 'Permanent',
            bounce_sub_type: 'General',
          },
          updatedAt: expect.any(Date),
        });
        expect((stored.updatedAt as Date).getTime()).toBeGreaterThan(
          OLD_STAMP.getTime(),
        );
      });

      it('writes the failure and suppression details to their own fields', async () => {
        await h.storeLedgerRow(own, ledgerRow());
        await write('em-ledger-1', {
          field: 'failed_at',
          at: T0,
          failedReason: 'reached_daily_quota',
        });
        await write('em-ledger-1', {
          field: 'suppressed_at',
          at: T0,
          suppressedType: 'OnAccountSuppressionList',
        });
        const [stored] = await h.ledgerRows(own);
        expect(stored.provider_outcome).toEqual({
          failed_at: T0,
          failed_reason: 'reached_daily_quota',
          suppressed_at: T0,
          suppressed_type: 'OnAccountSuppressionList',
        });
      });

      it('keeps the earliest time of an outcome: a later event leaves it, an earlier one moves it back, and other outcomes stay', async () => {
        await h.storeLedgerRow(
          own,
          ledgerRow({
            provider_outcome: { delivered_at: T0, bounced_at: T0 },
          }),
        );

        await expect(
          write('em-ledger-1', { field: 'delivered_at', at: LATER }),
        ).resolves.toBe('matched');
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          delivered_at: T0,
          bounced_at: T0,
        });

        await write('em-ledger-1', { field: 'delivered_at', at: EARLIER });
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          delivered_at: EARLIER,
          bounced_at: T0,
        });
      });

      it('writes no detail that is absent or empty, and keeps a detail already stored', async () => {
        await h.storeLedgerRow(
          own,
          ledgerRow({ provider_outcome: { bounce_type: 'Transient' } }),
        );
        await write('em-ledger-1', {
          field: 'bounced_at',
          at: T0,
          bounceType: '',
        });
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          bounce_type: 'Transient',
          bounced_at: T0,
        });
      });

      it('replaces a stored detail with a later non-empty one, whichever of the two sorts first', async () => {
        await h.storeLedgerRow(
          own,
          ledgerRow({
            provider_outcome: {
              bounced_at: T0,
              bounce_type: 'Permanent',
              bounce_sub_type: 'General',
            },
          }),
        );
        await expect(
          write('em-ledger-1', {
            field: 'bounced_at',
            at: LATER,
            bounceType: 'Transient',
            bounceSubType: 'MailboxFull',
          }),
        ).resolves.toBe('matched');
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          bounced_at: T0,
          bounce_type: 'Transient',
          bounce_sub_type: 'MailboxFull',
        });

        await write('em-ledger-1', {
          field: 'bounced_at',
          at: LATER,
          bounceType: 'Permanent',
          bounceSubType: 'General',
        });
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          bounced_at: T0,
          bounce_type: 'Permanent',
          bounce_sub_type: 'General',
        });
      });

      it('replaces a stored failure reason and a stored suppression type with a later one', async () => {
        await h.storeLedgerRow(
          own,
          ledgerRow({
            provider_outcome: {
              failed_at: T0,
              failed_reason: 'reached_daily_quota',
              suppressed_at: T0,
              suppressed_type: 'OnAccountSuppressionList',
            },
          }),
        );
        await write('em-ledger-1', {
          field: 'failed_at',
          at: LATER,
          failedReason: 'a_b_reason',
        });
        await write('em-ledger-1', {
          field: 'suppressed_at',
          at: LATER,
          suppressedType: 'a_b_type',
        });
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          failed_at: T0,
          failed_reason: 'a_b_reason',
          suppressed_at: T0,
          suppressed_type: 'a_b_type',
        });

        // The reverse order for each field: the stored value now sorts the
        // other way round, so a per-field `$min` or `$max` cannot pass.
        await write('em-ledger-1', {
          field: 'failed_at',
          at: LATER,
          failedReason: 'reached_daily_quota',
        });
        await write('em-ledger-1', {
          field: 'suppressed_at',
          at: LATER,
          suppressedType: 'OnAccountSuppressionList',
        });
        expect((await h.ledgerRows(own))[0].provider_outcome).toEqual({
          failed_at: T0,
          failed_reason: 'reached_daily_quota',
          suppressed_at: T0,
          suppressed_type: 'OnAccountSuppressionList',
        });
      });

      it.each([
        ['no status', ledgerRowWithoutStatus],
        ['another status', () => ledgerRow({ status: 'failed' })],
      ])(
        'matches the email row whatever its delivery status (%s)',
        async (_label, make) => {
          const row = make();
          await h.storeLedgerRow(own, row);
          await expect(write('em-ledger-1', bounced())).resolves.toBe(
            'matched',
          );
          expect(await h.ledgerRows(own)).toEqual([
            {
              ...row,
              provider_outcome: {
                bounced_at: T0,
                bounce_type: 'Permanent',
                bounce_sub_type: 'General',
              },
              updatedAt: expect.any(Date),
            },
          ]);
        },
      );

      it('throws and leaves the row as it was when its provider_outcome is null', async () => {
        const row = ledgerRow({ provider_outcome: null });
        await h.storeLedgerRow(own, row);
        await expect(write('em-ledger-1', bounced())).rejects.toThrow();
        expect(await h.ledgerRows(own)).toEqual([row]);
      });

      it('matches only an email row: a row with the message id on another channel answers unmatched and stays as it was', async () => {
        const push = ledgerRow({ channel: 'push' });
        await h.storeLedgerRow(own, push);
        await expect(write('em-ledger-1', bounced())).resolves.toBe(
          'unmatched',
        );
        expect(await h.ledgerRows(own)).toEqual([push]);
      });

      it('matches only its own message id', async () => {
        const row = ledgerRow({ provider_message_id: 'em-ledger-2' });
        await h.storeLedgerRow(own, row);
        await expect(write('em-ledger-1', bounced())).resolves.toBe(
          'unmatched',
        );
        expect(await h.ledgerRows(own)).toEqual([row]);
      });

      it.each(ROWS_WITHOUT_MESSAGE_ID)(
        'does not match an email row whose message id is %s: it answers unmatched and the row stays as it was',
        async (_label, make) => {
          const row = make();
          await h.storeLedgerRow(own, row);
          await expect(write('em-ledger-1', bounced())).resolves.toBe(
            'unmatched',
          );
          expect(await h.ledgerRows(own)).toEqual([row]);
        },
      );

      it('answers unmatched and creates no row when no row has the message id', async () => {
        await expect(write('em-ledger-1', bounced())).resolves.toBe(
          'unmatched',
        );
        expect(await h.ledgerRows(own)).toEqual([]);
        expect(await h.ledgerRows(other)).toEqual([]);
      });

      it('writes only its own ledger', async () => {
        const mine = ledgerRow();
        const theirs = ledgerRow();
        await h.storeLedgerRow(own, mine);
        await h.storeLedgerRow(other, theirs);
        await write('em-ledger-1', bounced());
        expect(await h.ledgerRows(other)).toEqual([theirs]);
        expect((await h.ledgerRows(own))[0]).toHaveProperty(
          'provider_outcome.bounced_at',
          T0,
        );
      });

      it('changes one row when two email rows share the message id', async () => {
        await h.storeLedgerRow(own, ledgerRow());
        await h.storeLedgerRow(own, ledgerRow());
        await expect(write('em-ledger-1', bounced())).resolves.toBe('matched');
        const written = (await h.ledgerRows(own)).filter(
          (row) => row.provider_outcome !== undefined,
        );
        expect(written).toHaveLength(1);
      });

      it('throws on a store failure, never answering unmatched', async () => {
        await expect(
          h.brokenPort()[method]('em-ledger-1', bounced()),
        ).rejects.toThrow();
      });
    });

    describe('findMemberSend', () => {
      it("answers the email row's id, member, send time and creation time only, as a plain row", async () => {
        const row = ledgerRow({
          user_id: MEMBER,
          sent_at: T0,
          provider_outcome: { delivered_at: T0 },
        });
        await h.storeLedgerRow('notification', row);
        const found = await h.port().findMemberSend('em-ledger-1');
        expectPlainRow(found);
        expect(found).toEqual({
          _id: row._id,
          user_id: MEMBER,
          sent_at: T0,
          createdAt: OLD_STAMP,
        });
      });

      it('leaves out a field the row lacks', async () => {
        const row = {
          _id: new Types.ObjectId(),
          channel: 'email',
          provider_message_id: 'em-ledger-1',
        };
        await h.storeLedgerRow('notification', row);
        await expect(
          h.port().findMemberSend('em-ledger-1'),
        ).resolves.toStrictEqual({ _id: row._id });
      });

      it('answers null for a row on another channel, another message id, or no row', async () => {
        await expect(
          h.port().findMemberSend('em-ledger-1'),
        ).resolves.toBeNull();
        await h.storeLedgerRow(
          'notification',
          ledgerRow({ channel: 'push', user_id: MEMBER }),
        );
        await h.storeLedgerRow(
          'notification',
          ledgerRow({ provider_message_id: 'em-ledger-2', user_id: MEMBER }),
        );
        await expect(
          h.port().findMemberSend('em-ledger-1'),
        ).resolves.toBeNull();
      });

      it.each(ROWS_WITHOUT_MESSAGE_ID)(
        'answers null for an email row whose message id is %s',
        async (_label, make) => {
          await h.storeLedgerRow('notification', {
            ...make(),
            user_id: MEMBER,
          });
          await expect(
            h.port().findMemberSend('em-ledger-1'),
          ).resolves.toBeNull();
        },
      );

      it('reads only the member ledger', async () => {
        await h.storeLedgerRow('ops_alert', ledgerRow({ user_id: MEMBER }));
        await expect(
          h.port().findMemberSend('em-ledger-1'),
        ).resolves.toBeNull();
      });

      it('throws on a store failure, never answering null', async () => {
        await expect(
          h.brokenPort().findMemberSend('em-ledger-1'),
        ).rejects.toThrow();
      });
    });
  });
}
