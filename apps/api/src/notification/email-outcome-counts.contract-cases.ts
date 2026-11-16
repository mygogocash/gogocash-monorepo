import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  EmailCountGroup,
  EmailCountQuery,
} from './notification-delivery.port';

/**
 * The cases both delivery ledgers' count reads keep (#6400 Part 6): the
 * member ledger's `outcomeCountsByMessage` and the ops ledger's
 * `outcomeCountsByAlert` answer the same aggregate on their own collection,
 * so one suite pins both. Each port's contract file calls it with its own row
 * shape and its own method.
 */
export type OutcomeSeed = {
  event_key: string;
  channel: string;
  status: string;
  createdAt: Date;
  sent_at?: Date;
  provider_error_kind?: string;
};

export interface OutcomeCountsHarness {
  /** One stored row of the ledger, in the ledger's own shape. */
  rowFor(seed: OutcomeSeed): Record<string, unknown>;
  /** The method under test, on a port over a store holding the count index. */
  read(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]>;
  /** The same method on a port whose database fails every read. */
  readBroken(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]>;
  reset(): Promise<void>;
  /** Stores the rows as given, `createdAt` included. */
  seed(rows: Array<Record<string, unknown>>): Promise<void>;
}

const OPTIONS = { maxTimeMS: 10_000 };
const FROM = new Date('2026-10-16T17:00:00.000Z');
const TO = new Date('2026-11-15T05:00:00.000Z');
const ms = (date: Date, delta: number) => new Date(date.getTime() + delta);
const day = (iso: string) => new Date(`${iso}T05:00:00.000Z`);

/** Groups carry no order: the answer is compared sorted by its group key. */
const sorted = (groups: EmailCountGroup[]) =>
  [...groups].sort((a, b) =>
    JSON.stringify(a._id) < JSON.stringify(b._id) ? -1 : 1,
  );

export function describeOutcomeCounts(
  label: string,
  harness: () => OutcomeCountsHarness,
  keys: { first: string; second: string },
): void {
  describe(`${label} outcome counts`, () => {
    let h: OutcomeCountsHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });
    const query = (over: Partial<EmailCountQuery> = {}): EmailCountQuery => ({
      keys: [keys.first, keys.second],
      channels: ['email', 'push'],
      from: FROM,
      to: TO,
      ...over,
    });
    const seed = (rows: OutcomeSeed[]) => h.seed(rows.map(h.rowFor));

    it('answers an empty array for an empty collection, and for a window, a message and a channel that match nothing', async () => {
      await expect(h.read(query(), OPTIONS)).resolves.toEqual([]);
      await seed([
        {
          event_key: keys.first,
          channel: 'email',
          status: 'sent',
          createdAt: day('2026-11-01'),
        },
      ]);
      await expect(
        h.read(query({ from: ms(TO, 1), to: ms(TO, 9) }), OPTIONS),
      ).resolves.toEqual([]);
      await expect(
        h.read(query({ keys: ['no.such.key'] }), OPTIONS),
      ).resolves.toEqual([]);
      await expect(
        h.read(query({ channels: ['line'] }), OPTIONS),
      ).resolves.toEqual([]);
    });

    it('groups by message, channel, status and failure kind, with each group count and newest sent time, as plain rows', async () => {
      const sentAt = (iso: string) => ({ sent_at: day(iso) });
      await seed([
        {
          event_key: keys.first,
          channel: 'email',
          status: 'sent',
          createdAt: day('2026-10-20'),
          ...sentAt('2026-10-20'),
        },
        {
          event_key: keys.first,
          channel: 'email',
          status: 'sent',
          createdAt: day('2026-11-02'),
          ...sentAt('2026-11-02'),
        },
        {
          event_key: keys.first,
          channel: 'email',
          status: 'failed',
          createdAt: day('2026-10-21'),
          provider_error_kind: 'rate_limited',
        },
        {
          event_key: keys.first,
          channel: 'email',
          status: 'failed',
          createdAt: day('2026-10-22'),
          provider_error_kind: 'rate_limited',
        },
        {
          event_key: keys.first,
          channel: 'email',
          status: 'failed',
          createdAt: day('2026-10-23'),
        },
        {
          event_key: keys.first,
          channel: 'email',
          status: 'claimed',
          createdAt: day('2026-10-24'),
        },
        {
          event_key: keys.first,
          channel: 'push',
          status: 'sent',
          createdAt: day('2026-10-25'),
          ...sentAt('2026-10-25'),
        },
        {
          event_key: keys.second,
          channel: 'email',
          status: 'sent',
          createdAt: day('2026-10-26'),
          ...sentAt('2026-10-26'),
        },
      ]);

      const groups = await h.read(query(), OPTIONS);

      expectPlainRow(groups);
      expectPlainRow(groups.map((group) => group._id));
      expect(sorted(groups)).toEqual(
        sorted([
          {
            _id: { event_key: keys.first, channel: 'email', status: 'sent' },
            count: 2,
            last_sent_at: day('2026-11-02'),
          },
          {
            _id: {
              event_key: keys.first,
              channel: 'email',
              status: 'failed',
              kind: 'rate_limited',
            },
            count: 2,
            last_sent_at: null,
          },
          {
            _id: { event_key: keys.first, channel: 'email', status: 'failed' },
            count: 1,
            last_sent_at: null,
          },
          {
            _id: { event_key: keys.first, channel: 'email', status: 'claimed' },
            count: 1,
            last_sent_at: null,
          },
          {
            _id: { event_key: keys.first, channel: 'push', status: 'sent' },
            count: 1,
            last_sent_at: day('2026-10-25'),
          },
          {
            _id: { event_key: keys.second, channel: 'email', status: 'sent' },
            count: 1,
            last_sent_at: day('2026-10-26'),
          },
        ]),
      );
    });

    it('counts a row at `from`, none before it, and none at `to` (the window is [from, to))', async () => {
      const at = (createdAt: Date): OutcomeSeed => ({
        event_key: keys.first,
        channel: 'email',
        status: 'claimed',
        createdAt,
      });
      await seed([
        at(ms(FROM, -1)),
        at(FROM),
        at(ms(TO, -1)),
        at(TO),
        at(ms(TO, 1)),
      ]);

      const groups = await h.read(query(), OPTIONS);

      expect(groups).toEqual([
        {
          _id: { event_key: keys.first, channel: 'email', status: 'claimed' },
          count: 2,
          last_sent_at: null,
        },
      ]);
    });

    it('counts only the asked messages and channels, and reads no member, address or provider field', async () => {
      await h.seed([
        {
          ...h.rowFor({
            event_key: keys.first,
            channel: 'email',
            status: 'sent',
            createdAt: day('2026-11-01'),
            sent_at: day('2026-11-01'),
          }),
          provider_message_id: 'recorded-provider-id',
        },
        h.rowFor({
          event_key: 'other.key',
          channel: 'email',
          status: 'sent',
          createdAt: day('2026-11-01'),
        }),
        h.rowFor({
          event_key: keys.first,
          channel: 'fax',
          status: 'sent',
          createdAt: day('2026-11-01'),
        }),
      ]);

      const groups = await h.read(query(), OPTIONS);

      expect(groups).toHaveLength(1);
      expect(Object.keys(groups[0]).sort()).toEqual([
        '_id',
        'count',
        'last_sent_at',
      ]);
      expect(JSON.stringify(groups)).not.toMatch(
        /recorded-provider-id|user_id|recipient|idempotency_key/,
      );
    });

    it('throws when the database fails, never an empty array', async () => {
      await expect(h.readBroken(query(), OPTIONS)).rejects.toThrow();
    });
  });
}

/**
 * The cases for `countIndexReady` on either ledger: each answer comes from a
 * port over a store set up one way.
 */
export interface CountIndexHarness {
  /** The store holds the index. */
  indexed(): Promise<boolean>;
  /** The collection exists and holds no such index. */
  unindexed(): Promise<boolean>;
  /** The fields are right and an option narrows the index (it is partial). */
  narrowed(): Promise<boolean>;
  /** The collection does not exist. */
  missing(): Promise<boolean>;
  /** The database fails every read. */
  broken(): Promise<boolean>;
}

export function describeCountIndexReady(
  label: string,
  harness: () => CountIndexHarness,
): void {
  describe(`${label} count index`, () => {
    it('answers true when the index is there', async () => {
      await expect(harness().indexed()).resolves.toBe(true);
    });

    it('answers false, and does not throw, when the index is missing, narrowed by an option, or the collection is missing', async () => {
      await expect(harness().unindexed()).resolves.toBe(false);
      await expect(harness().narrowed()).resolves.toBe(false);
      await expect(harness().missing()).resolves.toBe(false);
    });

    it('throws when the database fails, never false', async () => {
      await expect(harness().broken()).rejects.toThrow();
    });
  });
}
