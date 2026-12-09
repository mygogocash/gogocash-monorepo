import { Types } from 'mongoose';

import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import type {
  MintReservationHolder,
  MintReservationIdentity,
} from './involve-mint-reservation.port';

/**
 * #6465 Part 7b: the commands `MongoInvolveMintReservationAdapter` sends,
 * pinned without a database. CI runs this file. The contract
 * (`involve-mint-reservation.port.contract.*`) pins what each command does
 * to the rows; this file pins what is sent, which no row can show: the order
 * of a filter's keys, an option, the member's id as an ObjectId, and that a
 * refusal sends nothing.
 *
 * Each expected command is written out here as `InvolveService` sends it
 * today (`involve.service.ts:1708-2249` and `:2663`), with the service's
 * `new Date()` read as NOW, so a changed filter, update or option fails
 * here by name.
 */

const NOW = new Date('2026-11-28T08:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
/** `MINT_LEASE_MS`, `involve.service.ts:226`. */
const LEASE_END = at(120_000);
/** `PROVIDER_REJECTION_RETRY_COOLDOWN_MS`, `involve.service.ts:247`. */
const COOLDOWN_END = at(30_000);
/** `AFFILIATE_MINT_RESERVATION_RETENTION_MS`: 90 days. */
const RETENTION_END = at(90 * 24 * 60 * 60 * 1000);
/** `STUCK_RESERVATION_GRACE_MS`: 15 minutes. */
const STUCK_CUTOFF = at(-15 * 60 * 1000);

const ID = 'f'.repeat(64);
const MEMBER = '0fa100000000000000000001';
const LINK = 'https://invol.co/cl/minted-7001';
const HOLDER: MintReservationHolder = {
  ownerToken: 'owner-a',
  attemptToken: 'attempt-a',
};
const IDENTITY: MintReservationIdentity = {
  source: 'involve',
  userId: MEMBER,
  offerId: 7001,
  merchantId: 8001,
  destinationHash: 'c'.repeat(64),
  destinationUrl: 'https://shop.example.test/p/1',
};

/** A row as the store answers one: the member is an ObjectId. */
const storedRow = (fields: Record<string, unknown> = {}) => ({
  _id: ID,
  source: 'involve',
  user_id: new Types.ObjectId(MEMBER),
  offer_id: 7001,
  merchant_id: 8001,
  destination_hash: 'c'.repeat(64),
  destination_url: 'https://shop.example.test/p/1',
  status: 'reserved',
  owner_token: 'owner-a',
  attempt_token: 'attempt-a',
  lease_expires_at: LEASE_END,
  expires_at: RETENTION_END,
  created_at: NOW,
  updated_at: NOW,
  ...fields,
});

/** The same row as the port answers it: the member as hex. */
const portRow = (fields: Record<string, unknown> = {}) => ({
  ...storedRow(fields),
  user_id: MEMBER,
});

type Call = unknown[];

/**
 * An adapter over a driver collection that remembers every command and
 * answers `result`, or rejects with `failure`, and the names of the
 * collections the adapter asked the links' connection for.
 */
function adapterOver(result: unknown, failure?: unknown) {
  const calls: Call[] = [];
  const names: string[] = [];
  const command = (name: string) =>
    jest.fn(async (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (failure !== undefined) throw failure;
      return result;
    });
  const reservations = {
    insertOne: command('insertOne'),
    findOne: command('findOne'),
    findOneAndUpdate: command('findOneAndUpdate'),
    updateOne: command('updateOne'),
  };
  const deeplinks = {
    db: {
      collection: jest.fn((name: string) => {
        names.push(name);
        return reservations;
      }),
    },
  };
  return {
    calls,
    names,
    adapter: new MongoInvolveMintReservationAdapter(deeplinks as never),
  };
}

/**
 * What the collection was sent, compared two ways: by value and type
 * (`toStrictEqual`: an ObjectId is not its hex, a Date is not its text),
 * and by the text of the calls, which keeps the order of every key.
 */
function expectSent(actual: Call[], expected: Call[]): void {
  expect(actual).toStrictEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

const matched = (count: number) => ({
  acknowledged: true,
  matchedCount: count,
  modifiedCount: count,
  upsertedCount: 0,
  upsertedId: null,
});

describe('MongoInvolveMintReservationAdapter commands (#6465 Part 7b)', () => {
  describe('acquire', () => {
    const firstTake = {
      _id: ID,
      source: 'involve',
      user_id: new Types.ObjectId(MEMBER),
      offer_id: 7001,
      merchant_id: 8001,
      destination_hash: 'c'.repeat(64),
      destination_url: 'https://shop.example.test/p/1',
      status: 'reserved',
      owner_token: 'owner-a',
      attempt_token: 'attempt-a',
      lease_expires_at: LEASE_END,
      expires_at: RETENTION_END,
      created_at: NOW,
      updated_at: NOW,
    };

    it("sends insertOne of the new row in the service's key order, the member as an ObjectId, and no option, on affiliate_mint_reservations", async () => {
      const { adapter, calls, names } = adapterOver({ acknowledged: true });

      await adapter.acquire(ID, IDENTITY, HOLDER, NOW);

      expectSent(calls, [['insertOne', firstTake]]);
      expect(names).toEqual(['affiliate_mint_reservations']);
    });

    it('answers inserted with the row it sent, the member as lower-case hex though it was given in capitals', async () => {
      const { adapter, calls } = adapterOver({ acknowledged: true });

      const answer = await adapter.acquire(
        ID,
        { ...IDENTITY, userId: MEMBER.toUpperCase() },
        HOLDER,
        NOW,
      );

      expect(answer).toStrictEqual({ outcome: 'inserted', row: portRow() });
      expectSent(calls, [['insertOne', firstTake]]);
    });

    it('answers duplicate for the store error code 11000, and sends nothing more: the winner is read by the caller', async () => {
      const refusal = Object.assign(new Error('E11000 duplicate key error'), {
        code: 11000,
      });
      const { adapter, calls } = adapterOver(undefined, refusal);

      await expect(
        adapter.acquire(ID, IDENTITY, HOLDER, NOW),
      ).resolves.toStrictEqual({ outcome: 'duplicate' });
      expect(calls.map(([name]) => name)).toEqual(['insertOne']);
    });

    it.each([
      [
        'the older code 11001',
        Object.assign(new Error('E11001'), { code: 11001 }),
      ],
      [
        'the code 11000 as text',
        Object.assign(new Error('E11000'), { code: '11000' }),
      ],
      [
        'a duplicate inside writeErrors only',
        Object.assign(new Error('bulk write'), {
          writeErrors: [{ code: 11000 }],
        }),
      ],
      [
        'a refused write that is no duplicate',
        Object.assign(new Error('view'), { code: 166 }),
      ],
      ['an error with no code', new Error('connection reset')],
    ])(
      "rethrows %s unchanged, as the service's own duplicate test reads only code 11000",
      async (_label, failure) => {
        const { adapter, calls } = adapterOver(undefined, failure);

        await expect(adapter.acquire(ID, IDENTITY, HOLDER, NOW)).rejects.toBe(
          failure,
        );
        expect(calls).toHaveLength(1);
      },
    );

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['a number', 1_764_316_800],
      ['text that is no id', 'not-a-member-id'],
      ['12 characters', 'a1a1a1a1a1a1'],
      ['25 hex digits', `${MEMBER}0`],
    ])(
      'refuses a member id of %s before any command',
      async (_label, userId) => {
        const { adapter, calls, names } = adapterOver({ acknowledged: true });

        await expect(
          adapter.acquire(
            ID,
            { ...IDENTITY, userId: userId as never },
            HOLDER,
            NOW,
          ),
        ).rejects.toThrow(
          'A mint reservation member id must be 24 hex digits.',
        );
        expect(calls).toEqual([]);
        expect(names).toEqual([]);
      },
    );
  });

  describe('findById', () => {
    it('sends findOne with _id alone, no projection and no option', async () => {
      const { adapter, calls } = adapterOver(null);

      await expect(adapter.findById(ID)).resolves.toBeNull();

      expectSent(calls, [['findOne', { _id: ID }]]);
    });

    it('answers the row whole as a new plain object: the member as hex, every date a new date, every other value as stored', async () => {
      const stored = storedRow({
        status: 'committed',
        tracked_deeplink: LINK,
        provider_status_code: 200,
        committed_at: NOW,
      });
      const { adapter } = adapterOver(stored);

      const found = await adapter.findById(ID);

      expect(found).toStrictEqual(
        portRow({
          status: 'committed',
          tracked_deeplink: LINK,
          provider_status_code: 200,
          committed_at: NOW,
        }),
      );
      expect(Object.getPrototypeOf(found)).toBe(Object.prototype);
      expect(found).not.toBe(stored);
      expect(found?.created_at).not.toBe(stored.created_at);
    });

    it('answers a member id stored as null as null, one stored without it as no key, and one stored as text, hex or not, as null', async () => {
      const withNull = await adapterOver(
        storedRow({ user_id: null }),
      ).adapter.findById(ID);
      const lacking = Object.fromEntries(
        Object.entries(storedRow()).filter(([key]) => key !== 'user_id'),
      );
      const withNone = await adapterOver(lacking).adapter.findById(ID);
      const withText = await adapterOver(
        storedRow({ user_id: 'legacy-text' }),
      ).adapter.findById(ID);
      const withHexText = await adapterOver(
        storedRow({ user_id: new Types.ObjectId().toHexString() }),
      ).adapter.findById(ID);

      expect(withNull?.user_id).toBeNull();
      expect(Object.keys(withNone ?? {})).not.toContain('user_id');
      expect(withText?.user_id).toBeNull();
      expect(withHexText?.user_id).toBeNull();
    });

    it("rethrows the store's error unchanged", async () => {
      const failure = new Error('read failed');

      await expect(
        adapterOver(undefined, failure).adapter.findById(ID),
      ).rejects.toBe(failure);
    });
  });

  /** The `$set` of every take: the holder, a fresh lease and retention. */
  const takeSet = (holder: MintReservationHolder) => ({
    owner_token: holder.ownerToken,
    attempt_token: holder.attemptToken,
    lease_expires_at: LEASE_END,
    expires_at: RETENTION_END,
    updated_at: NOW,
  });

  describe.each([
    [
      'reclaimExpiredUnstarted',
      {
        _id: ID,
        status: 'reserved',
        lease_expires_at: { $lte: NOW },
        provider_started_at: { $exists: false },
      },
      { $set: takeSet(HOLDER) },
    ],
    [
      'reclaimPreMintFailed',
      {
        _id: ID,
        status: 'pre_mint_failed',
        provider_started_at: { $exists: false },
      },
      {
        $set: { status: 'reserved', ...takeSet(HOLDER) },
        $unset: { pre_mint_failed_at: '', failure_code: '' },
      },
    ],
    [
      'reclaimProviderRejected',
      {
        _id: ID,
        status: 'provider_rejected',
        lease_expires_at: { $lte: NOW },
      },
      {
        $set: { status: 'reserved', ...takeSet(HOLDER) },
        $unset: {
          provider_started_at: '',
          provider_rejected_at: '',
          provider_status_code: '',
          failure_code: '',
        },
      },
    ],
    [
      'reclaimExpiredUncertainProviderStarted',
      {
        _id: ID,
        status: 'provider_started',
        lease_expires_at: { $lte: STUCK_CUTOFF },
        tracked_deeplink: { $exists: false },
        provider_status_code: { $exists: false },
      },
      {
        $set: { status: 'reserved', ...takeSet(HOLDER) },
        $unset: { provider_started_at: '', ops_alerted_at: '' },
      },
    ],
  ] as const)('%s', (method, filter, update) => {
    it('sends findOneAndUpdate with the filter in this key order, the update, and returnDocument after', async () => {
      const { adapter, calls } = adapterOver(null);

      await expect(adapter[method](ID, HOLDER, NOW)).resolves.toBeNull();

      expectSent(calls, [
        ['findOneAndUpdate', filter, update, { returnDocument: 'after' }],
      ]);
    });

    it('answers the row the store answers, the member as hex', async () => {
      const { adapter } = adapterOver(storedRow({ owner_token: 'owner-a' }));

      await expect(adapter[method](ID, HOLDER, NOW)).resolves.toStrictEqual(
        portRow({ owner_token: 'owner-a' }),
      );
    });

    it("rethrows the store's error unchanged", async () => {
      const failure = new Error('write failed');

      await expect(
        adapterOver(undefined, failure).adapter[method](ID, HOLDER, NOW),
      ).rejects.toBe(failure);
    });
  });

  describe.each([
    [
      'markPreMintFailed',
      (adapter: MongoInvolveMintReservationAdapter) =>
        adapter.markPreMintFailed(ID, HOLDER, NOW),
      {
        _id: ID,
        status: 'reserved',
        owner_token: 'owner-a',
        attempt_token: 'attempt-a',
        provider_started_at: { $exists: false },
      },
      {
        $set: {
          status: 'pre_mint_failed',
          pre_mint_failed_at: NOW,
          failure_code: 'upstream_auth_failed',
          expires_at: RETENTION_END,
          updated_at: NOW,
        },
      },
    ],
    [
      'markProviderStarted',
      (adapter: MongoInvolveMintReservationAdapter) =>
        adapter.markProviderStarted(ID, HOLDER, NOW),
      {
        _id: ID,
        status: 'reserved',
        owner_token: 'owner-a',
        attempt_token: 'attempt-a',
        lease_expires_at: { $gt: NOW },
        provider_started_at: { $exists: false },
      },
      {
        $set: {
          status: 'provider_started',
          provider_started_at: NOW,
          lease_expires_at: LEASE_END,
          updated_at: NOW,
        },
        $unset: { expires_at: '' },
      },
    ],
    [
      'markProviderRejected',
      (adapter: MongoInvolveMintReservationAdapter) =>
        adapter.markProviderRejected(
          ID,
          HOLDER,
          { statusCode: 429, failureCode: 'provider_rate_limited' },
          NOW,
        ),
      {
        _id: ID,
        status: 'provider_started',
        owner_token: 'owner-a',
        attempt_token: 'attempt-a',
      },
      {
        $set: {
          status: 'provider_rejected',
          provider_rejected_at: NOW,
          provider_status_code: 429,
          failure_code: 'provider_rate_limited',
          lease_expires_at: COOLDOWN_END,
          expires_at: RETENTION_END,
          updated_at: NOW,
        },
      },
    ],
    [
      'markReservationCommitted',
      (adapter: MongoInvolveMintReservationAdapter) =>
        adapter.markReservationCommitted(ID, LINK, NOW),
      {
        _id: ID,
        status: { $in: ['provider_succeeded', 'committed'] },
        tracked_deeplink: LINK,
      },
      {
        $set: {
          status: 'committed',
          committed_at: NOW,
          updated_at: NOW,
          expires_at: RETENTION_END,
        },
      },
    ],
  ] as const)('%s', (_method, call, filter, update) => {
    it('sends updateOne with the filter in this key order, the update, and no option', async () => {
      const { adapter, calls } = adapterOver(matched(1));

      await call(adapter);

      expectSent(calls, [['updateOne', filter, update]]);
    });

    it.each([
      [1, true],
      [0, false],
    ])('answers %s matched row(s) as %s', async (count, answer) => {
      await expect(call(adapterOver(matched(count)).adapter)).resolves.toBe(
        answer,
      );
    });

    it("rethrows the store's error unchanged", async () => {
      const failure = new Error('write failed');

      await expect(call(adapterOver(undefined, failure).adapter)).rejects.toBe(
        failure,
      );
    });
  });

  describe('persistProviderResult', () => {
    it("sends findOneAndUpdate fenced by the holder and a live lease, the link's set, the retention's unset, and returnDocument after", async () => {
      const { adapter, calls } = adapterOver(null);

      await expect(
        adapter.persistProviderResult(ID, HOLDER, LINK, NOW),
      ).resolves.toBeNull();

      expectSent(calls, [
        [
          'findOneAndUpdate',
          {
            _id: ID,
            status: 'provider_started',
            owner_token: 'owner-a',
            attempt_token: 'attempt-a',
            lease_expires_at: { $gt: NOW },
          },
          {
            $set: {
              status: 'provider_succeeded',
              tracked_deeplink: LINK,
              provider_succeeded_at: NOW,
              updated_at: NOW,
            },
            $unset: { expires_at: '' },
          },
          { returnDocument: 'after' },
        ],
      ]);
    });

    it('answers the stored result, the member as hex', async () => {
      const after = { status: 'provider_succeeded', tracked_deeplink: LINK };
      const { adapter } = adapterOver(storedRow(after));

      await expect(
        adapter.persistProviderResult(ID, HOLDER, LINK, NOW),
      ).resolves.toStrictEqual(portRow(after));
    });

    it("rethrows the store's error unchanged, after one command", async () => {
      const failure = new Error('write failed');
      const { adapter, calls } = adapterOver(undefined, failure);

      await expect(
        adapter.persistProviderResult(ID, HOLDER, LINK, NOW),
      ).rejects.toBe(failure);
      expect(calls).toHaveLength(1);
    });
  });

  describe('findDurableResult', () => {
    it('with a fence, sends findOne with _id, the durable statuses, the link, then the owner and the attempt', async () => {
      const { adapter, calls } = adapterOver(null);

      await adapter.findDurableResult(ID, LINK, HOLDER);

      expectSent(calls, [
        [
          'findOne',
          {
            _id: ID,
            status: { $in: ['provider_succeeded', 'committed'] },
            tracked_deeplink: LINK,
            owner_token: 'owner-a',
            attempt_token: 'attempt-a',
          },
        ],
      ]);
    });

    it('without a fence, sends findOne with _id, the durable statuses and the link only', async () => {
      const { adapter, calls } = adapterOver(null);

      await adapter.findDurableResult(ID, LINK, null);

      expectSent(calls, [
        [
          'findOne',
          {
            _id: ID,
            status: { $in: ['provider_succeeded', 'committed'] },
            tracked_deeplink: LINK,
          },
        ],
      ]);
    });

    it('answers the stored result, the member as hex, or null', async () => {
      const durable = { status: 'committed', tracked_deeplink: LINK };

      await expect(
        adapterOver(storedRow(durable)).adapter.findDurableResult(
          ID,
          LINK,
          null,
        ),
      ).resolves.toStrictEqual(portRow(durable));
      await expect(
        adapterOver(null).adapter.findDurableResult(ID, LINK, HOLDER),
      ).resolves.toBeNull();
    });

    it("rethrows the store's error unchanged", async () => {
      const failure = new Error('read failed');

      await expect(
        adapterOver(undefined, failure).adapter.findDurableResult(
          ID,
          LINK,
          null,
        ),
      ).rejects.toBe(failure);
    });
  });

  describe('reconcileProviderSucceededFromCache', () => {
    const reconcileFilter = {
      _id: ID,
      status: 'provider_succeeded',
      source: 'involve',
      user_id: new Types.ObjectId(MEMBER),
      offer_id: 7001,
      merchant_id: 8001,
      destination_hash: 'c'.repeat(64),
      destination_url: 'https://shop.example.test/p/1',
      tracked_deeplink: LINK,
    };

    it('sends updateOne with the identity in this key order, the member as an ObjectId though given in capitals, the commit, and no option; answers nothing', async () => {
      const { adapter, calls } = adapterOver(matched(0));

      await expect(
        adapter.reconcileProviderSucceededFromCache(
          ID,
          { ...IDENTITY, userId: MEMBER.toUpperCase() },
          LINK,
          NOW,
        ),
      ).resolves.toBeUndefined();

      expectSent(calls, [
        [
          'updateOne',
          reconcileFilter,
          {
            $set: {
              status: 'committed',
              committed_at: NOW,
              updated_at: NOW,
              expires_at: RETENTION_END,
            },
          },
        ],
      ]);
    });

    it.each([
      ['undefined', undefined],
      ['text that is no id', 'not-a-member-id'],
      ['12 characters', 'a1a1a1a1a1a1'],
    ])(
      'refuses a member id of %s before any command',
      async (_label, userId) => {
        const { adapter, calls } = adapterOver(matched(1));

        await expect(
          adapter.reconcileProviderSucceededFromCache(
            ID,
            { ...IDENTITY, userId: userId as never },
            LINK,
            NOW,
          ),
        ).rejects.toThrow('24 hex digits');
        expect(calls).toEqual([]);
      },
    );

    it("rethrows the store's error unchanged", async () => {
      const failure = new Error('write failed');

      await expect(
        adapterOver(
          undefined,
          failure,
        ).adapter.reconcileProviderSucceededFromCache(ID, IDENTITY, LINK, NOW),
      ).rejects.toBe(failure);
    });
  });
});
