import type { InvolveStorageIndexPort } from './involve-storage-index.port';

/**
 * The contract every `InvolveStorageIndexPort` adapter keeps (#6465 Part 3).
 * The MongoDB adapter runs it now. A later store runs the same suite.
 *
 * Every definition below is written out as a literal, so a changed name, key
 * order, uniqueness, TTL or partial predicate fails a named test.
 *
 * Each filter predicate has its own decoy: a row that matches every other
 * condition and differs in that one alone.
 *
 * - The manual identity index is limited to `source: 'manual'`, a numeric
 *   `provider_offer_id` and a numeric `provider_merchant_id`. A pair of rows
 *   that repeats an identity and is outside the limit through ONE predicate
 *   alone must not block it, once per predicate.
 * - The destination duplicate check only looks at rows whose `source` and
 *   `destination_hash` are strings, and groups on five fields. A pair that
 *   repeats an identity is ignored through one missing string alone, and a
 *   pair that differs in one identity field alone is not a duplicate, once
 *   per field.
 * - `hasDestinationIdentityIndex` answers true for two definitions (the
 *   exact one and a stricter one with no limit) and false for each way a
 *   definition can differ in one thing: its uniqueness, an extra key, a
 *   missing key, the key order, the direction of a key, an extra predicate,
 *   the type of each of the two predicates, and its name.
 */

/** The collections the port's indexes live on. */
export type IndexTarget =
  | 'offers'
  | 'deeplinks'
  | 'gogosense_activation_events'
  | 'affiliate_mint_reservations';

export type StoredIndex = {
  name: string;
  /** Ordered: the order of the keys is part of the definition. */
  key: ReadonlyArray<readonly [string, 1 | -1]>;
  unique: boolean;
  /** The predicate the index is limited to, or null when it covers every row. */
  partialFilter: Record<string, unknown> | null;
  /** Seconds after a row's date before the store deletes it, or null. */
  expireAfterSeconds: number | null;
};

/** A row to store: `id` is 24 hex digits; every other field is stored as given. */
export type SeedRow = { id: string } & Record<string, unknown>;

export interface InvolveStorageIndexContractHarness {
  port(): InvolveStorageIndexPort;
  /** A port on a store that refuses every command. */
  brokenPort(): InvolveStorageIndexPort;
  /** Empties the four collections and drops every user index on them. */
  reset(): Promise<void>;
  seed(target: IndexTarget, rows: readonly SeedRow[]): Promise<void>;
  /** Canonical documents, sorted, for an untouched-row compare. */
  snapshot(target: IndexTarget): Promise<string[]>;
  /** Creates each index as given, over the rows already seeded. */
  setIndexes(
    target: IndexTarget,
    indexes: readonly StoredIndex[],
  ): Promise<void>;
  /** User indexes only (`_id_` left out), in name order. */
  indexes(target: IndexTarget): Promise<StoredIndex[]>;
  /**
   * Makes the next removal of the index of this name fail for a reason other
   * than "it is not there". The test replica set has no fail points, so a
   * MongoDB harness rejects that one call on the collection object.
   */
  refuseDropOf(name: string): void;
}

const MANUAL_IDENTITY: StoredIndex = {
  name: 'manual_offer_provider_identity_unique_v1',
  key: [
    ['source', 1],
    ['provider_offer_id', 1],
    ['provider_merchant_id', 1],
  ],
  unique: true,
  partialFilter: {
    source: 'manual',
    provider_offer_id: { $type: 'number' },
    provider_merchant_id: { $type: 'number' },
  },
  expireAfterSeconds: null,
};

const ACTIVATION_TTL: StoredIndex = {
  name: 'manual_offer_activation_expiry_v1',
  key: [['expires_at', 1]],
  unique: false,
  partialFilter: { source: 'shop_detail_manual' },
  expireAfterSeconds: 0,
};

const SETTLED = [
  'reserved',
  'committed',
  'pre_mint_failed',
  'provider_rejected',
];
const retention = (
  name: string,
  statuses: string[],
  expireAfterSeconds = 0,
): StoredIndex => ({
  name,
  key: [['expires_at', 1]],
  unique: false,
  partialFilter: { status: { $in: statuses } },
  expireAfterSeconds,
});
const RETENTION_V3 = retention(
  'affiliate_mint_reservation_safe_expiry_v3',
  SETTLED,
);
const RETENTION_V2 = retention('affiliate_mint_reservation_safe_expiry_v2', [
  'committed',
  'pre_mint_failed',
]);
const RETENTION_V1 = retention('affiliate_mint_reservation_safe_expiry_v1', [
  'committed',
]);

const STUCK_SWEEP: StoredIndex = {
  name: 'affiliate_mint_reservation_stuck_sweep_v1',
  key: [
    ['status', 1],
    ['lease_expires_at', 1],
    ['ops_alerted_at', 1],
  ],
  unique: false,
  partialFilter: null,
  expireAfterSeconds: null,
};

const DESTINATION_KEY: StoredIndex['key'] = [
  ['source', 1],
  ['user_id', 1],
  ['offer_id', 1],
  ['merchant_id', 1],
  ['destination_hash', 1],
];
const DESTINATION: StoredIndex = {
  name: 'affiliate_destination_identity_unique_v1',
  key: DESTINATION_KEY,
  unique: true,
  partialFilter: {
    destination_hash: { $type: 'string' },
    source: { $type: 'string' },
  },
  expireAfterSeconds: null,
};

const id = (n: number): string => `0f${n.toString(16).padStart(22, '0')}`;

/** A row with no `undefined` value: a store keeps that as null. */
function row(fields: SeedRow): SeedRow {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as SeedRow;
}

const manual = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id(n),
    source: 'manual',
    offer_id: n,
    provider_offer_id: 7001,
    provider_merchant_id: 70010,
    ...fields,
  });

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
let deeplinkCount = 0;
const deeplink = (fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id(8000 + ++deeplinkCount),
    source: 'involve',
    user_id: 'user-1',
    offer_id: 339,
    merchant_id: 7339,
    destination_hash: HASH_A,
    deeplink: 'https://invol.co/seed',
    ...fields,
  });

const byName = (a: StoredIndex, b: StoredIndex): number =>
  a.name < b.name ? -1 : 1;

async function expectIndexes(
  h: InvolveStorageIndexContractHarness,
  target: IndexTarget,
  indexes: readonly StoredIndex[],
): Promise<void> {
  expect(await h.indexes(target)).toEqual([...indexes].sort(byName));
}

export function describeInvolveStorageIndexPortContract(
  name: string,
  harness: () => InvolveStorageIndexContractHarness,
): void {
  describe(`InvolveStorageIndexPort (${name})`, () => {
    let h: InvolveStorageIndexContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      deeplinkCount = 0;
    });

    describe('ensureManualProviderIdentityIndex', () => {
      it('creates the unique index on source, provider_offer_id and provider_merchant_id, limited to numeric ids on manual rows', async () => {
        await h.port().ensureManualProviderIdentityIndex();

        await expectIndexes(h, 'offers', [MANUAL_IDENTITY]);
      });

      it('leaves every offer row as it was', async () => {
        await h.seed('offers', [
          manual(1),
          manual(2, { provider_offer_id: 7002 }),
        ]);
        const before = await h.snapshot('offers');

        await h.port().ensureManualProviderIdentityIndex();

        expect(await h.snapshot('offers')).toEqual(before);
      });

      it('is safe to call again', async () => {
        await h.port().ensureManualProviderIdentityIndex();
        await h.port().ensureManualProviderIdentityIndex();

        await expectIndexes(h, 'offers', [MANUAL_IDENTITY]);
      });

      it('throws and creates no index while two manual rows share one identity', async () => {
        await h.seed('offers', [manual(1), manual(2)]);

        await expect(
          h.port().ensureManualProviderIdentityIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'offers', []);
      });

      it.each([
        ['provider_offer_id', { provider_offer_id: 7002 }],
        ['provider_merchant_id', { provider_merchant_id: 70020 }],
      ])(
        'treats two manual rows that differ only in %s as two identities',
        async (_field, other) => {
          await h.seed('offers', [manual(1), manual(2, other)]);

          await h.port().ensureManualProviderIdentityIndex();

          await expectIndexes(h, 'offers', [MANUAL_IDENTITY]);
        },
      );

      it.each([
        [
          'source is not manual',
          [manual(1, { source: 'involve' }), manual(2, { source: 'involve' })],
        ],
        [
          'provider_offer_id is not a number',
          [
            manual(1, { provider_offer_id: '7001' }),
            manual(2, { provider_offer_id: '7001' }),
          ],
        ],
        [
          'provider_merchant_id is not a number',
          [
            manual(1, { provider_merchant_id: '70010' }),
            manual(2, { provider_merchant_id: '70010' }),
          ],
        ],
        [
          'provider_merchant_id is missing',
          [
            manual(1, { provider_merchant_id: undefined }),
            manual(2, { provider_merchant_id: undefined }),
          ],
        ],
      ])(
        'creates the index although two rows outside its limit repeat an identity: %s',
        async (_case, rows) => {
          await h.seed('offers', rows);

          await h.port().ensureManualProviderIdentityIndex();

          await expectIndexes(h, 'offers', [MANUAL_IDENTITY]);
        },
      );

      it('throws and leaves an index of the same name with other options as it was', async () => {
        const other: StoredIndex = {
          ...MANUAL_IDENTITY,
          unique: false,
          partialFilter: null,
        };
        await h.setIndexes('offers', [other]);

        await expect(
          h.port().ensureManualProviderIdentityIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'offers', [other]);
      });

      it('throws when the store refuses the index', async () => {
        await expect(
          h.brokenPort().ensureManualProviderIdentityIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'offers', []);
      });
    });

    describe('ensureManualActivationRetentionIndex', () => {
      const events = (): SeedRow[] => [
        {
          id: id(101),
          user_id: 'u1',
          source: 'shop_detail_manual',
          expires_at: new Date('2099-01-01T00:00:00.000Z'),
        },
        {
          id: id(102),
          user_id: 'u2',
          source: 'shop_detail',
          expires_at: new Date('2099-01-01T00:00:00.000Z'),
        },
      ];

      it('creates the index on expires_at that expires a row at that time, limited to manual receipts', async () => {
        await h.port().ensureManualActivationRetentionIndex();

        await expectIndexes(h, 'gogosense_activation_events', [ACTIVATION_TTL]);
      });

      it('leaves every activation event as it was', async () => {
        await h.seed('gogosense_activation_events', events());
        const before = await h.snapshot('gogosense_activation_events');

        await h.port().ensureManualActivationRetentionIndex();

        expect(await h.snapshot('gogosense_activation_events')).toEqual(before);
      });

      it('is safe to call again', async () => {
        await h.port().ensureManualActivationRetentionIndex();
        await h.port().ensureManualActivationRetentionIndex();

        await expectIndexes(h, 'gogosense_activation_events', [ACTIVATION_TTL]);
      });

      it('throws and leaves an index of the same name that expires rows at another time as it was', async () => {
        const other: StoredIndex = {
          ...ACTIVATION_TTL,
          expireAfterSeconds: 3600,
        };
        await h.setIndexes('gogosense_activation_events', [other]);

        await expect(
          h.port().ensureManualActivationRetentionIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'gogosense_activation_events', [other]);
      });

      it('throws when the store refuses the index', async () => {
        await expect(
          h.brokenPort().ensureManualActivationRetentionIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'gogosense_activation_events', []);
      });
    });

    describe('ensureMintReservationRetentionIndex', () => {
      it('creates the index on expires_at that expires a row at that time, limited to the four settled statuses, and counts no failed removal', async () => {
        await expect(
          h.port().ensureMintReservationRetentionIndex(),
        ).resolves.toEqual({ failedLegacyDrops: 0 });

        await expectIndexes(h, 'affiliate_mint_reservations', [RETENTION_V3]);
      });

      it('removes the v2 and v1 indexes and no other index', async () => {
        const unrelated: StoredIndex = {
          name: 'owner_token_1',
          key: [['owner_token', 1]],
          unique: false,
          partialFilter: null,
          expireAfterSeconds: null,
        };
        await h.setIndexes('affiliate_mint_reservations', [
          RETENTION_V2,
          RETENTION_V1,
          STUCK_SWEEP,
          unrelated,
        ]);

        await expect(
          h.port().ensureMintReservationRetentionIndex(),
        ).resolves.toEqual({ failedLegacyDrops: 0 });

        await expectIndexes(h, 'affiliate_mint_reservations', [
          RETENTION_V3,
          STUCK_SWEEP,
          unrelated,
        ]);
      });

      it.each([
        ['v1 is already gone', [RETENTION_V2]],
        ['v2 is already gone', [RETENTION_V1]],
      ])(
        'removes the older index that is there and counts no failure when %s',
        async (_case, present) => {
          await h.setIndexes('affiliate_mint_reservations', present);

          await expect(
            h.port().ensureMintReservationRetentionIndex(),
          ).resolves.toEqual({ failedLegacyDrops: 0 });

          await expectIndexes(h, 'affiliate_mint_reservations', [RETENTION_V3]);
        },
      );

      it('removes nothing and throws when the new index cannot be created', async () => {
        const conflicting = retention(RETENTION_V3.name, SETTLED, 3600);
        await h.setIndexes('affiliate_mint_reservations', [
          conflicting,
          RETENTION_V2,
          RETENTION_V1,
        ]);

        await expect(
          h.port().ensureMintReservationRetentionIndex(),
        ).rejects.toThrow();

        await expectIndexes(h, 'affiliate_mint_reservations', [
          conflicting,
          RETENTION_V2,
          RETENTION_V1,
        ]);
      });

      it('counts one failure and still removes v1 when the store refuses to remove v2', async () => {
        await h.setIndexes('affiliate_mint_reservations', [
          RETENTION_V2,
          RETENTION_V1,
        ]);
        h.refuseDropOf(RETENTION_V2.name);

        await expect(
          h.port().ensureMintReservationRetentionIndex(),
        ).resolves.toEqual({ failedLegacyDrops: 1 });

        await expectIndexes(h, 'affiliate_mint_reservations', [
          RETENTION_V3,
          RETENTION_V2,
        ]);
      });

      it('counts two failures and keeps the new index when the store refuses to remove either older one', async () => {
        await h.setIndexes('affiliate_mint_reservations', [
          RETENTION_V2,
          RETENTION_V1,
        ]);
        h.refuseDropOf(RETENTION_V2.name);
        h.refuseDropOf(RETENTION_V1.name);

        await expect(
          h.port().ensureMintReservationRetentionIndex(),
        ).resolves.toEqual({ failedLegacyDrops: 2 });

        await expectIndexes(h, 'affiliate_mint_reservations', [
          RETENTION_V3,
          RETENTION_V2,
          RETENTION_V1,
        ]);
      });

      it('is safe to call again', async () => {
        await h.port().ensureMintReservationRetentionIndex();
        await expect(
          h.port().ensureMintReservationRetentionIndex(),
        ).resolves.toEqual({ failedLegacyDrops: 0 });

        await expectIndexes(h, 'affiliate_mint_reservations', [RETENTION_V3]);
      });

      it('throws when the store refuses the index', async () => {
        await expect(
          h.brokenPort().ensureMintReservationRetentionIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'affiliate_mint_reservations', []);
      });
    });

    describe('ensureStuckReservationSweepIndex', () => {
      it('creates the compound index on status, lease_expires_at and ops_alerted_at, in that order, neither unique nor partial', async () => {
        await h.port().ensureStuckReservationSweepIndex();

        await expectIndexes(h, 'affiliate_mint_reservations', [STUCK_SWEEP]);
      });

      it('is safe to call again', async () => {
        await h.port().ensureStuckReservationSweepIndex();
        await h.port().ensureStuckReservationSweepIndex();

        await expectIndexes(h, 'affiliate_mint_reservations', [STUCK_SWEEP]);
      });

      it('throws and leaves an index of the same name with another key as it was', async () => {
        const other: StoredIndex = { ...STUCK_SWEEP, key: [['status', 1]] };
        await h.setIndexes('affiliate_mint_reservations', [other]);

        await expect(
          h.port().ensureStuckReservationSweepIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'affiliate_mint_reservations', [other]);
      });

      it('throws when the store refuses the index', async () => {
        await expect(
          h.brokenPort().ensureStuckReservationSweepIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'affiliate_mint_reservations', []);
      });
    });

    describe('ensureDestinationIdentityIndex', () => {
      it('answers ready and creates the unique index on the five identity keys, limited to string sources and hashes', async () => {
        await expect(h.port().ensureDestinationIdentityIndex()).resolves.toBe(
          'ready',
        );

        await expectIndexes(h, 'deeplinks', [DESTINATION]);
      });

      it.each([
        ['source', { source: 'optimise' }],
        ['user_id', { user_id: 'user-2' }],
        ['offer_id', { offer_id: 340 }],
        ['merchant_id', { merchant_id: 7340 }],
        ['destination_hash', { destination_hash: HASH_B }],
      ])(
        'answers ready for two rows that differ only in %s',
        async (_field, other) => {
          await h.seed('deeplinks', [deeplink(), deeplink(other)]);

          await expect(h.port().ensureDestinationIdentityIndex()).resolves.toBe(
            'ready',
          );

          await expectIndexes(h, 'deeplinks', [DESTINATION]);
        },
      );

      it('answers duplicates, creates no index and writes no row when two hashed rows share every identity field', async () => {
        await h.seed('deeplinks', [
          deeplink(),
          deeplink({ deeplink: 'https://invol.co/second' }),
          deeplink({ offer_id: 340 }),
        ]);
        const before = await h.snapshot('deeplinks');

        await expect(h.port().ensureDestinationIdentityIndex()).resolves.toBe(
          'duplicates',
        );

        await expectIndexes(h, 'deeplinks', []);
        expect(await h.snapshot('deeplinks')).toEqual(before);
      });

      it.each([
        ['has no hash', { destination_hash: undefined }],
        ['has a null hash', { destination_hash: null }],
        ['has a numeric hash', { destination_hash: 12345 }],
        ['has no source', { source: undefined }],
        ['has a null source', { source: null }],
        ['has a numeric source', { source: 7 }],
      ])(
        'answers ready although two rows repeat an identity when each %s',
        async (_case, fields) => {
          await h.seed('deeplinks', [deeplink(fields), deeplink(fields)]);

          await expect(h.port().ensureDestinationIdentityIndex()).resolves.toBe(
            'ready',
          );

          await expectIndexes(h, 'deeplinks', [DESTINATION]);
        },
      );

      it('is safe to call again', async () => {
        await h.port().ensureDestinationIdentityIndex();
        await expect(h.port().ensureDestinationIdentityIndex()).resolves.toBe(
          'ready',
        );

        await expectIndexes(h, 'deeplinks', [DESTINATION]);
      });

      it('throws and leaves an index of the same name that is not unique as it was', async () => {
        const other: StoredIndex = { ...DESTINATION, unique: false };
        await h.setIndexes('deeplinks', [other]);

        await expect(
          h.port().ensureDestinationIdentityIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'deeplinks', [other]);
      });

      it('throws when the store refuses the check or the index', async () => {
        await expect(
          h.brokenPort().ensureDestinationIdentityIndex(),
        ).rejects.toThrow();
        await expectIndexes(h, 'deeplinks', []);
      });
    });

    describe('hasDestinationIdentityIndex', () => {
      const without = (index: StoredIndex, patch: Partial<StoredIndex>) => ({
        ...index,
        ...patch,
      });
      it.each([
        ['the exact index', DESTINATION, true],
        [
          'a stricter unique index with no limit',
          without(DESTINATION, { partialFilter: null }),
          true,
        ],
        [
          'an index that is not unique',
          without(DESTINATION, { unique: false }),
          false,
        ],
        [
          'an index with a sixth key',
          without(DESTINATION, {
            key: [...DESTINATION_KEY, ['unsafe_extra', 1]],
          }),
          false,
        ],
        [
          'an index with a key missing',
          without(DESTINATION, { key: DESTINATION_KEY.slice(0, 4) }),
          false,
        ],
        [
          'the five keys in another order',
          without(DESTINATION, {
            key: [
              DESTINATION_KEY[1],
              DESTINATION_KEY[0],
              ...DESTINATION_KEY.slice(2),
            ],
          }),
          false,
        ],
        [
          'the five keys in order with one of them descending',
          without(DESTINATION, {
            key: [
              DESTINATION_KEY[0],
              DESTINATION_KEY[1],
              ['offer_id', -1],
              DESTINATION_KEY[3],
              DESTINATION_KEY[4],
            ],
          }),
          false,
        ],
        [
          'a limit with a third predicate',
          without(DESTINATION, {
            partialFilter: {
              destination_hash: { $type: 'string' },
              source: { $type: 'string' },
              environment: 'dev',
            },
          }),
          false,
        ],
        [
          'a limit whose hash predicate is another type',
          without(DESTINATION, {
            partialFilter: {
              destination_hash: { $type: 'number' },
              source: { $type: 'string' },
            },
          }),
          false,
        ],
        [
          'a limit whose source predicate is another type',
          without(DESTINATION, {
            partialFilter: {
              destination_hash: { $type: 'string' },
              source: { $type: 'number' },
            },
          }),
          false,
        ],
        [
          'the exact definition under another name',
          without(DESTINATION, {
            name: 'affiliate_destination_identity_unique_v2',
          }),
          false,
        ],
      ])('answers for %s', async (_case, index, expected) => {
        await h.setIndexes('deeplinks', [index]);

        await expect(h.port().hasDestinationIdentityIndex()).resolves.toBe(
          expected,
        );
      });

      it('answers false when the collection holds no such index', async () => {
        await h.seed('deeplinks', [deeplink()]);

        await expect(h.port().hasDestinationIdentityIndex()).resolves.toBe(
          false,
        );
      });

      it('answers true once the index has been ensured, and changes no index', async () => {
        // The collection exists before the first check: a store may refuse to
        // list the indexes of one that was never created, and the service
        // reads that refusal as "not ready".
        await h.seed('deeplinks', [deeplink()]);
        await expect(h.port().hasDestinationIdentityIndex()).resolves.toBe(
          false,
        );
        await h.port().ensureDestinationIdentityIndex();

        await expect(h.port().hasDestinationIdentityIndex()).resolves.toBe(
          true,
        );
        await expectIndexes(h, 'deeplinks', [DESTINATION]);
      });

      it('throws when the store cannot list its indexes, and answers neither true nor false', async () => {
        await expect(
          h.brokenPort().hasDestinationIdentityIndex(),
        ).rejects.toThrow();
      });
    });
  });
}
