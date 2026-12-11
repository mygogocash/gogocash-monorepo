import { Types } from 'mongoose';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';
import type { CustomerBillingAccountPort } from './customer-billing-account.port';
import type { GoGoPassBillingLedgerPort } from './gogopass-billing-ledger.port';
import type {
  GoGoPassBillingMemberDataPort,
  GoGoPassBillingMemberRowsKey,
} from './gogopass-billing-member-data.port';
import type { GoGoPassIndexInfo } from './gogopass-index.contract';
import type { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';

/**
 * The contracts every adapter of the four `customer-billing` ports of #6404
 * Part 1b keeps: `CustomerBillingAccountPort`, `GoGoPassIndexReadinessPort`,
 * `GoGoPassBillingLedgerPort` and `GoGoPassBillingMemberDataPort`. An
 * in-memory store runs them in CI
 * (`customer-billing.port.contract.fake.spec.ts`); a real replica set runs
 * them with `npm run test:mongo`
 * (`customer-billing.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * Every clause of every read has a decoy row that differs from a wanted row
 * in that clause alone, and every branch of an `$or` and every value of an
 * `$in` has a row that is found only through it; each test names the clause
 * its rows stand for. Every method rejects when the store is down, and no
 * method answers an empty list, null, zero, `'missing'` or `'duplicate'` for
 * it.
 */
type Row = Record<string, unknown>;

/** An index to build, in the store's own terms. */
export type ContractIndex = {
  key: Record<string, 1 | -1>;
  name: string;
  unique?: true;
  partialFilterExpression?: Row;
  sparse?: true;
  hidden?: true;
  expireAfterSeconds?: number;
  collation?: { locale: string };
};

export interface CustomerBillingContractOptions {
  /** Skip GoGoPassIndexReadinessPort (deferred on PG until unmigrated tables/indexes land). */
  omitReadinessPort?: boolean;
  /** `users` in 0005_core_users.sql lacks `*_is_null` marker columns for explicit null vs omitted. */
  omitUsersNullMarkers?: boolean;
  /** `users_id_objectid` CHECK in 0005_core_users.sql refuses non-24-lowercase-hex ids. */
  rejectNonObjectIdUsers?: boolean;
  /** Skip Mongo-only dynamic `prepareLedger` (`sparse: true`, `_id_`) tests; PG verifies static 0042 indexes. */
  omitDynamicLedgerIndexPrep?: boolean;
}

export interface CustomerBillingContractHarness {
  accountPort(): CustomerBillingAccountPort;
  readinessPort?(): GoGoPassIndexReadinessPort;
  ledgerPort(): GoGoPassBillingLedgerPort;
  memberDataPort(): GoGoPassBillingMemberDataPort;
  /** Each port over a store that is down: every read fails, every write is refused. */
  brokenAccountPort(): CustomerBillingAccountPort;
  brokenReadinessPort?(): GoGoPassIndexReadinessPort;
  brokenLedgerPort(): GoGoPassBillingLedgerPort;
  brokenMemberDataPort(): GoGoPassBillingMemberDataPort;
  /**
   * Empties the members, removes the ledger collection and the readiness
   * collections the suite made, so each test starts with no ledger.
   */
  reset(): Promise<void>;
  /** Writes members exactly as given, outside the port. */
  storeMembers(...rows: Row[]): Promise<void>;
  /** Makes the ledger collection with these indexes (and the store's own id index). */
  prepareLedger(indexes: readonly ContractIndex[]): Promise<void>;
  /** Writes ledger rows exactly as given, outside the port (the ledger must exist). */
  storeLedgerRows(...rows: Row[]): Promise<void>;
  /** The ledger rows as stored, without `_id`, `__v` and `createdAt`. */
  ledgerRows(): Promise<Row[]>;
  /** Makes collection `name` with these indexes (and the store's own id index). */
  prepareCollection(
    name: string,
    indexes: readonly ContractIndex[],
  ): Promise<void>;
}

/** The ledger collection, as the writer and the reader name it. */
export const CONTRACT_LEDGER = 'gogopass_billing_events';
/** Two collections only the readiness contract makes. */
export const CONTRACT_INDEX_TARGET = 'contract_readiness_target';
export const CONTRACT_INDEX_OTHER = 'contract_readiness_other';
export const CONTRACT_INDEX_EMPTY = 'contract_readiness_empty';

/** A fixed 24-hex id: `6404c0b1`, the group, then the number. */
const hexOf = (group: number, n: number): string =>
  `6404c0b1${group.toString(16).padStart(2, '0')}${n
    .toString(16)
    .padStart(14, '0')}`;
const oid = (group: number, n: number) => new Types.ObjectId(hexOf(group, n));
/** A synthetic RevenueCat id, lower case, as the account stores it. */
const rc = (n: number) =>
  `6404abcd-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const at = (iso: string) => new Date(iso);
/**
 * A row without the keys whose value is `undefined`: such a key means "not
 * stored", and the MongoDB driver would store it as null.
 */
const stored = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** The ledger's four required indexes, as the migration builds them. */
export const CONTRACT_LEDGER_INDEXES: readonly ContractIndex[] = [
  {
    key: { event_id: 1 },
    name: 'uniq_gogopass_billing_event_id',
    unique: true,
  },
  {
    key: { store: 1, store_transaction_id: 1, event_type: 1 },
    name: 'uniq_gogopass_billing_store_transaction_event',
    partialFilterExpression: {
      event_type: { $in: ['initial', 'renewal', 'refund', 'refund_reversed'] },
    },
    unique: true,
  },
  {
    key: { user_id: 1, event_type: 1, observed_at: 1 },
    name: 'gogopass_billing_user_events',
    partialFilterExpression: { user_id: { $type: 'objectId' } },
  },
  {
    key: { app_user_id: 1 },
    name: 'gogopass_billing_app_user',
    partialFilterExpression: { app_user_id: { $type: 'string' } },
  },
];

/** The options an index entry may carry, besides its name and key. */
const INDEX_OPTIONS = [
  'unique',
  'partialFilterExpression',
  'sparse',
  'hidden',
  'expireAfterSeconds',
  'collation',
] as const;

/** One listed index reduced to the fields the readiness checks read. */
function indexView(index: GoGoPassIndexInfo): Row {
  const view: Row = {
    name: index.name,
    key: Object.entries(index.key ?? {}),
  };
  for (const option of INDEX_OPTIONS) {
    if (index[option] === undefined) continue;
    view[option] =
      option === 'collation'
        ? { locale: index.collation?.locale }
        : index[option];
  }
  return view;
}

/** What `indexView` makes of a built index. */
function expectedView(index: ContractIndex): Row {
  const view: Row = { name: index.name, key: Object.entries(index.key) };
  for (const option of INDEX_OPTIONS) {
    if (index[option] !== undefined) view[option] = index[option];
  }
  return view;
}

const ID_INDEX_VIEW = { name: '_id_', key: [['_id', 1]] };

const byName = (left: Row, right: Row) =>
  String(left.name).localeCompare(String(right.name));

export function describeCustomerBillingPortContracts(
  name: string,
  harness: () => CustomerBillingContractHarness,
  options: CustomerBillingContractOptions = {},
): void {
  let h: CustomerBillingContractHarness;
  beforeEach(async () => {
    h = harness();
    await h.reset();
  });

  // -------------------------------------------------------------------
  describe(`CustomerBillingAccountPort contract: ${name}`, () => {
    const member = (n: number, fields: Row = {}): Row => ({
      _id: oid(1, n),
      id_firebase: `synthetic-firebase-billing-contract-${n}`,
      username: `synthetic-member-${n}`,
      market: 'TH',
      ...fields,
    });

    it('answers the member with that id: the id as 24 lower-case hex characters and the email as stored, nothing else (clause: _id; decoy: the member stored before it)', async () => {
      await h.storeMembers(
        member(1, { email: 'member.one@example.invalid' }),
        member(2, { email: 'member.two@example.invalid' }),
      );
      const row = await h.accountPort().findAccount(hexOf(1, 2));
      expectExactPortRow(row, ['_id', 'email']);
      expect(row).toStrictEqual({
        _id: hexOf(1, 2),
        email: 'member.two@example.invalid',
      });
    });

    it('answers null when no member has the id', async () => {
      await h.storeMembers(member(1, { email: 'member.one@example.invalid' }));
      await expect(
        h.accountPort().findAccount(hexOf(1, 9)),
      ).resolves.toBeNull();
    });

    it('finds the member by its id given in capitals, and answers the id in lower case', async () => {
      await h.storeMembers(
        member(3, { email: 'member.three@example.invalid' }),
      );
      await expect(
        h.accountPort().findAccount(hexOf(1, 3).toUpperCase()),
      ).resolves.toStrictEqual({
        _id: hexOf(1, 3),
        email: 'member.three@example.invalid',
      });
    });

    it('keeps the email exactly as stored: absent when not stored, null when stored as null, never trimmed', async () => {
      await h.storeMembers(
        member(4),
        member(5, { email: null }),
        member(6, { email: '  Spaced.Member@Example.invalid  ' }),
      );
      await expect(
        h.accountPort().findAccount(hexOf(1, 4)),
      ).resolves.toStrictEqual({ _id: hexOf(1, 4) });
      await expect(
        h.accountPort().findAccount(hexOf(1, 5)),
      ).resolves.toStrictEqual(
        options.omitUsersNullMarkers
          ? { _id: hexOf(1, 5) }
          : { _id: hexOf(1, 5), email: null },
      );
      await expect(
        h.accountPort().findAccount(hexOf(1, 6)),
      ).resolves.toStrictEqual({
        _id: hexOf(1, 6),
        email: '  Spaced.Member@Example.invalid  ',
      });
    });

    it('rejects an id that is not 24 hex characters, before answering anything', async () => {
      await h.storeMembers(member(1, { email: 'member.one@example.invalid' }));
      await expect(
        h.accountPort().findAccount('not-a-member-id'),
      ).rejects.toBeDefined();
      await expect(
        h.accountPort().findAccount(hexOf(1, 1).slice(1)),
      ).rejects.toBeDefined();
    });

    it('rejects when the store is down, instead of answering null', async () => {
      await expect(
        h.brokenAccountPort().findAccount(hexOf(1, 1)),
      ).rejects.toBeDefined();
    });
  });

  // -------------------------------------------------------------------
  if (!options.omitReadinessPort) {
    describe(`GoGoPassIndexReadinessPort contract: ${name}`, () => {
      const built: ContractIndex[] = [
        { key: { a: 1, b: -1 }, name: 'contract_a_b', unique: true },
        {
          key: { c: 1 },
          name: 'contract_c_partial',
          partialFilterExpression: { c: { $type: 'string' } },
        },
        { key: { d: 1 }, name: 'contract_d_sparse', sparse: true },
        { key: { e: 1 }, name: 'contract_e_hidden', hidden: true },
        { key: { f: 1 }, name: 'contract_f_ttl', expireAfterSeconds: 60 },
        { key: { g: 1 }, name: 'contract_g_th', collation: { locale: 'th' } },
        { key: { b: 1, a: 1 }, name: 'contract_b_a' },
      ];

      it('answers every index of the collection asked for, each with its name, its key in stored order and only the options it was built with (clause: the collection; decoy: another collection and its index)', async () => {
        await h.prepareCollection(CONTRACT_INDEX_OTHER, [
          { key: { z: 1 }, name: 'contract_z_other', unique: true },
        ]);
        await h.prepareCollection(CONTRACT_INDEX_TARGET, built);
        const listed = await h.readinessPort!().listIndexes(
          CONTRACT_INDEX_TARGET,
        );
        expect(Array.isArray(listed)).toBe(true);
        expectPlainRow(listed as GoGoPassIndexInfo[]);
        expect(
          (listed as GoGoPassIndexInfo[]).map(indexView).sort(byName),
        ).toStrictEqual(
          [ID_INDEX_VIEW, ...built.map(expectedView)].sort(byName),
        );
      });

      it("answers 'missing' for a collection that does not exist, and the store's own id index for one that exists with no other", async () => {
        await h.prepareCollection(CONTRACT_INDEX_EMPTY, []);
        await expect(
          h.readinessPort!().listIndexes('contract_readiness_never_made'),
        ).resolves.toBe('missing');
        const listed =
          await h.readinessPort!().listIndexes(CONTRACT_INDEX_EMPTY);
        expect((listed as GoGoPassIndexInfo[]).map(indexView)).toStrictEqual([
          ID_INDEX_VIEW,
        ]);
      });

      it("rejects when the listing fails, instead of answering 'missing' or a list", async () => {
        await expect(
          h.brokenReadinessPort!().listIndexes(CONTRACT_INDEX_TARGET),
        ).rejects.toBeDefined();
      });
    });
  }

  // -------------------------------------------------------------------
  describe(`GoGoPassBillingLedgerPort contract: ${name}`, () => {
    const member = (n: number, fields: Row = {}): Row => ({
      _id: oid(2, n),
      id_firebase: `synthetic-firebase-ledger-contract-${n}`,
      email: `ledger.member.${n}@example.invalid`,
      username: `synthetic-ledger-member-${n}`,
      market: 'TH',
      ...fields,
    });

    if (!options.omitDynamicLedgerIndexPrep) {
      describe('listLedgerIndexes', () => {
        it('answers every index of the ledger collection with its options (clause: the ledger collection; decoy: an index of another collection)', async () => {
          await h.prepareCollection(CONTRACT_INDEX_OTHER, [
            { key: { event_id: 1 }, name: 'contract_other_event_id' },
          ]);
          const extra: ContractIndex = {
            key: { observed_at: -1 },
            name: 'contract_ledger_extra',
            sparse: true,
          };
          await h.prepareLedger([...CONTRACT_LEDGER_INDEXES, extra]);
          const listed = await h.ledgerPort().listLedgerIndexes();
          expect(Array.isArray(listed)).toBe(true);
          expectPlainRow(listed as GoGoPassIndexInfo[]);
          expect(
            (listed as GoGoPassIndexInfo[]).map(indexView).sort(byName),
          ).toStrictEqual(
            [
              ID_INDEX_VIEW,
              ...[...CONTRACT_LEDGER_INDEXES, extra].map(expectedView),
            ].sort(byName),
          );
        });

        it("answers 'missing' while the ledger collection does not exist, and only the id index once it exists with no other", async () => {
          await expect(h.ledgerPort().listLedgerIndexes()).resolves.toBe(
            'missing',
          );
          await h.prepareLedger([]);
          const listed = await h.ledgerPort().listLedgerIndexes();
          expect((listed as GoGoPassIndexInfo[]).map(indexView)).toStrictEqual([
            ID_INDEX_VIEW,
          ]);
        });

        it("rejects when the listing fails, instead of answering 'missing' or a list", async () => {
          await expect(
            h.brokenLedgerPort().listLedgerIndexes(),
          ).rejects.toBeDefined();
        });
      });
    }

    describe('findMembersByAppUserIds', () => {
      const sortById = (rows: Row[]) =>
        [...rows].sort((l, r) => String(l._id).localeCompare(String(r._id)));

      it('answers the member whose stored id is asked for, with only the four fields as stored (clause: the id list; decoys: members holding other ids, and one with none)', async () => {
        await h.storeMembers(
          member(1, {
            revenuecat_app_user_id: rc(1),
            deletion_requested_at: null,
            anonymized_at: null,
            membership_tier: 'plus',
          }),
          member(2, { revenuecat_app_user_id: rc(2) }),
          member(3),
        );
        const found = await h.ledgerPort().findMembersByAppUserIds([rc(1)]);
        expect(found).toHaveLength(1);
        expectExactPortRow(
          found[0],
          options.omitUsersNullMarkers
            ? ['_id', 'revenuecat_app_user_id']
            : [
                '_id',
                'revenuecat_app_user_id',
                'deletion_requested_at',
                'anonymized_at',
              ],
        );
        expect(found).toStrictEqual([
          options.omitUsersNullMarkers
            ? {
                _id: hexOf(2, 1),
                revenuecat_app_user_id: rc(1),
              }
            : {
                _id: hexOf(2, 1),
                revenuecat_app_user_id: rc(1),
                deletion_requested_at: null,
                anonymized_at: null,
              },
        ]);
      });

      it('finds each member through its own id of the list (each value of the list; decoy: the member of the id left out)', async () => {
        await h.storeMembers(
          member(1, { revenuecat_app_user_id: rc(1) }),
          member(2, { revenuecat_app_user_id: rc(2) }),
          member(3, { revenuecat_app_user_id: rc(3) }),
        );
        await expect(
          h
            .ledgerPort()
            .findMembersByAppUserIds([rc(1), rc(3)])
            .then(sortById),
        ).resolves.toStrictEqual([
          { _id: hexOf(2, 1), revenuecat_app_user_id: rc(1) },
          { _id: hexOf(2, 3), revenuecat_app_user_id: rc(3) },
        ]);
        await expect(
          h.ledgerPort().findMembersByAppUserIds(['synthetic-alias', rc(2)]),
        ).resolves.toStrictEqual([
          { _id: hexOf(2, 2), revenuecat_app_user_id: rc(2) },
        ]);
      });

      it('answers at most two members (the limit; decoy: a third member holding an asked id)', async () => {
        await h.storeMembers(
          member(1, { revenuecat_app_user_id: rc(1) }),
          member(2, { revenuecat_app_user_id: rc(2) }),
          member(3, { revenuecat_app_user_id: rc(3) }),
        );
        const found = await h
          .ledgerPort()
          .findMembersByAppUserIds([rc(1), rc(2), rc(3)]);
        expect(found).toHaveLength(2);
        for (const row of found) {
          expect([hexOf(2, 1), hexOf(2, 2), hexOf(2, 3)]).toContain(row._id);
        }
      });

      it('keeps a stored date and a stored null as stored, and leaves an unstored field absent', async () => {
        const deletion = at('2026-11-01T02:00:00.000Z');
        const erasure = at('2026-11-02T03:00:00.000Z');
        await h.storeMembers(
          member(1, {
            revenuecat_app_user_id: rc(1),
            deletion_requested_at: deletion,
          }),
          member(2, { revenuecat_app_user_id: rc(2), anonymized_at: erasure }),
        );
        await expect(
          h
            .ledgerPort()
            .findMembersByAppUserIds([rc(1), rc(2)])
            .then(sortById),
        ).resolves.toStrictEqual([
          {
            _id: hexOf(2, 1),
            revenuecat_app_user_id: rc(1),
            deletion_requested_at: deletion,
          },
          {
            _id: hexOf(2, 2),
            revenuecat_app_user_id: rc(2),
            anonymized_at: erasure,
          },
        ]);
      });

      it('compares the ids as the store keeps them: an id asked for in capitals or with spaces finds the member', async () => {
        await h.storeMembers(member(4, { revenuecat_app_user_id: rc(4) }));
        for (const asked of [rc(4).toUpperCase(), `  ${rc(4)}  `]) {
          await expect(
            h.ledgerPort().findMembersByAppUserIds([asked]),
          ).resolves.toStrictEqual([
            { _id: hexOf(2, 4), revenuecat_app_user_id: rc(4) },
          ]);
        }
      });

      it('never finds a member whose stored id differs from the asked one in case or spaces, either way (decoys: the stored id in capitals, and padded)', async () => {
        await h.storeMembers(
          member(7, { revenuecat_app_user_id: rc(7).toUpperCase() }),
          member(8, { revenuecat_app_user_id: `  ${rc(8)}  ` }),
        );
        for (const asked of [rc(7), rc(7).toUpperCase(), rc(8)]) {
          await expect(
            h.ledgerPort().findMembersByAppUserIds([asked]),
          ).resolves.toStrictEqual([]);
        }
      });

      it('answers a member id stored as an ObjectId, or as 24 hex characters of text, in lower-case hex; any other stored id as null', async () => {
        if (options.rejectNonObjectIdUsers) {
          await expect(
            h.storeMembers({
              ...member(5, { revenuecat_app_user_id: rc(5) }),
              _id: 'synthetic-text-member-id',
            }),
          ).rejects.toBeDefined();
          await expect(
            h.storeMembers({
              ...member(6, { revenuecat_app_user_id: rc(6) }),
              _id: hexOf(2, 6).toUpperCase(),
            }),
          ).rejects.toBeDefined();
          await h.storeMembers({
            ...member(6, { revenuecat_app_user_id: rc(6) }),
            _id: hexOf(2, 6),
          });
          await expect(
            h.ledgerPort().findMembersByAppUserIds([rc(6)]),
          ).resolves.toStrictEqual([
            { _id: hexOf(2, 6), revenuecat_app_user_id: rc(6) },
          ]);
          return;
        }
        await h.storeMembers(
          {
            ...member(5, { revenuecat_app_user_id: rc(5) }),
            _id: 'synthetic-text-member-id',
          },
          {
            ...member(6, { revenuecat_app_user_id: rc(6) }),
            _id: hexOf(2, 6).toUpperCase(),
          },
        );
        await expect(
          h.ledgerPort().findMembersByAppUserIds([rc(5)]),
        ).resolves.toStrictEqual([
          { _id: null, revenuecat_app_user_id: rc(5) },
        ]);
        await expect(
          h.ledgerPort().findMembersByAppUserIds([rc(6)]),
        ).resolves.toStrictEqual([
          { _id: hexOf(2, 6), revenuecat_app_user_id: rc(6) },
        ]);
      });

      it('rejects when the store is down, instead of answering no member', async () => {
        await expect(
          h.brokenLedgerPort().findMembersByAppUserIds([rc(1)]),
        ).rejects.toBeDefined();
      });
    });

    describe('insertEvent', () => {
      const event = (n: number, fields: Row = {}) => ({
        provider: 'revenuecat' as const,
        verification: 'reported' as const,
        event_id: `synthetic-ledger-contract-event-${n}`,
        provider_event_type: 'RENEWAL',
        event_type: 'renewal' as const,
        store: 'app_store',
        store_transaction_id: `synthetic-store-transaction-${n}`,
        product_id: 'gogopass_monthly_thb_v2',
        period_type: 'normal' as const,
        environment: 'production' as const,
        price_minor: 4900,
        currency: 'THB',
        observed_at: at('2026-11-10T01:00:00.000Z'),
        received_at: at('2026-11-10T01:00:05.000Z'),
        ...fields,
      });

      it('inserts the row with the member link stored as the member id, and answers inserted', async () => {
        await h.prepareLedger(CONTRACT_LEDGER_INDEXES);
        await expect(
          h.ledgerPort().insertEvent({
            ...event(1),
            app_user_id: rc(1),
            user_id: hexOf(2, 1),
          }),
        ).resolves.toBe('inserted');
        await expect(h.ledgerRows()).resolves.toStrictEqual([
          { ...event(1), app_user_id: rc(1), user_id: oid(2, 1) },
        ]);
      });

      it('inserts a row with no member link without one', async () => {
        await h.prepareLedger(CONTRACT_LEDGER_INDEXES);
        await expect(h.ledgerPort().insertEvent(event(2))).resolves.toBe(
          'inserted',
        );
        await expect(h.ledgerRows()).resolves.toStrictEqual([event(2)]);
      });

      it('answers duplicate for an event id the ledger holds, and writes nothing', async () => {
        await h.prepareLedger(CONTRACT_LEDGER_INDEXES);
        await h.ledgerPort().insertEvent(event(3));
        await expect(
          h.ledgerPort().insertEvent(
            event(3, {
              store_transaction_id: 'synthetic-store-transaction-other',
              price_minor: 9900,
            }),
          ),
        ).resolves.toBe('duplicate');
        await expect(h.ledgerRows()).resolves.toStrictEqual([event(3)]);
      });

      it('answers duplicate for a money event on a stored store transaction and type; a cancel, another type or another store on it is inserted', async () => {
        await h.prepareLedger(CONTRACT_LEDGER_INDEXES);
        const tx = {
          store_transaction_id: 'synthetic-store-transaction-fence',
        };
        await h
          .ledgerPort()
          .insertEvent(event(4, { ...tx, event_type: 'initial' }));
        await expect(
          h
            .ledgerPort()
            .insertEvent(event(5, { ...tx, event_type: 'initial' })),
        ).resolves.toBe('duplicate');
        await expect(
          h
            .ledgerPort()
            .insertEvent(event(6, { ...tx, event_type: 'renewal' })),
        ).resolves.toBe('inserted');
        await expect(
          h.ledgerPort().insertEvent(
            event(7, {
              ...tx,
              event_type: 'cancel',
              provider_event_type: 'CANCELLATION',
              price_minor: 0,
            }),
          ),
        ).resolves.toBe('inserted');
        await expect(
          h.ledgerPort().insertEvent(
            event(8, {
              ...tx,
              event_type: 'cancel',
              provider_event_type: 'CANCELLATION',
              price_minor: 0,
            }),
          ),
        ).resolves.toBe('inserted');
        await expect(
          h
            .ledgerPort()
            .insertEvent(
              event(9, { ...tx, event_type: 'initial', store: 'play_store' }),
            ),
        ).resolves.toBe('inserted');
        const stored = await h.ledgerRows();
        expect(stored.map((row) => row.event_id).sort()).toStrictEqual(
          [4, 6, 7, 8, 9].map((n) => `synthetic-ledger-contract-event-${n}`),
        );
      });

      it("rejects when the store refuses the write for any other reason, instead of answering 'duplicate' or 'inserted'", async () => {
        await expect(
          h.brokenLedgerPort().insertEvent(event(10)),
        ).rejects.toBeDefined();
      });
    });
  });

  // -------------------------------------------------------------------
  describe(`GoGoPassBillingMemberDataPort contract: ${name}`, () => {
    const X = hexOf(3, 1);
    const Y = hexOf(3, 2);
    const Z = hexOf(3, 3);
    const OLD_X_RC = '$RCAnonymousID:synthetic-older-id-of-x';
    const keyOf = (
      userId: string,
      revenueCatAppUserId: unknown,
    ): GoGoPassBillingMemberRowsKey => ({ userId, revenueCatAppUserId });
    const X_KEY = keyOf(X, rc(31));

    /** A ledger row carrying every field, the hidden ones included. */
    const ledgerRow = (n: number, fields: Row = {}): Row =>
      stored({
        _id: oid(4, n),
        provider: 'revenuecat',
        verification: 'reported',
        event_id: `synthetic-member-read-event-${n}`,
        provider_event_type: 'RENEWAL',
        event_type: 'renewal',
        store: 'app_store',
        store_transaction_id: `synthetic-member-read-transaction-${n}`,
        original_transaction_id: `synthetic-member-read-original-${n}`,
        product_id: 'gogopass_monthly_thb_v2',
        period_type: 'normal',
        environment: 'production',
        price_minor: 4900,
        currency: 'THB',
        observed_at: at(`2026-10-${String(n).padStart(2, '0')}T01:00:00.000Z`),
        received_at: at('2026-11-01T00:00:00.000Z'),
        ...fields,
      });

    /**
     * Which rows belong to X, and why. X's account holds `rc(31)`; Y's holds
     * `rc(32)`.
     */
    const rows = {
      /** Linked to X and holding X's id: through both branches. */
      both: ledgerRow(1, { user_id: oid(3, 1), app_user_id: rc(31) }),
      /** Linked to X under an older id: through the link branch alone. */
      linkOnly: ledgerRow(2, { user_id: oid(3, 1), app_user_id: OLD_X_RC }),
      /** No link, X's id: through the RevenueCat branch alone (null by a missing field). */
      idOnly: ledgerRow(3, { app_user_id: rc(31) }),
      /** A link stored as null, X's id: through the RevenueCat branch and the null value. */
      nullLink: ledgerRow(4, { user_id: null, app_user_id: rc(31) }),
      /** X's id but linked to Y: never X's (decoy for the link rule). */
      otherLink: ledgerRow(5, { user_id: oid(3, 2), app_user_id: rc(31) }),
      /** No link, Y's id: not X's (decoy for the RevenueCat branch's value). */
      otherId: ledgerRow(6, { app_user_id: rc(32) }),
      /** Y's own row. */
      yOwn: ledgerRow(7, { user_id: oid(3, 2), app_user_id: rc(32) }),
      /** Nobody's: no link and no id, and an empty id. */
      noIds: ledgerRow(8, {}),
      emptyId: ledgerRow(9, { app_user_id: '' }),
    };

    /** The member-read fields of a stored row, `_id` as text. */
    const view = (row: Row): Row => {
      const kept: Row = { _id: String(row._id) };
      for (const field of [
        'event_type',
        'observed_at',
        'product_id',
        'new_product_id',
        'period_type',
        'store',
        'environment',
        'price_minor',
        'currency',
        'reason',
        'is_family_share',
        'purchased_at',
        'expires_at',
      ]) {
        if (row[field] !== undefined) kept[field] = row[field];
      }
      return kept;
    };
    const ids = (list: Row[]) => list.map((row) => String(row._id));
    const idOf = (row: Row) => String(row._id);

    const memberAccounts = (): Row[] => [
      {
        _id: oid(3, 1),
        id_firebase: 'synthetic-firebase-member-read-x',
        email: 'member.x@example.invalid',
        revenuecat_app_user_id: rc(31),
        anonymized_at: null,
      },
      {
        _id: oid(3, 2),
        id_firebase: 'synthetic-firebase-member-read-y',
        email: 'member.y@example.invalid',
        revenuecat_app_user_id: rc(32),
        anonymized_at: at('2026-11-03T00:00:00.000Z'),
      },
      {
        _id: oid(3, 3),
        id_firebase: 'synthetic-firebase-member-read-z',
        email: 'member.z@example.invalid',
      },
    ];

    async function seed(...extra: Row[]): Promise<void> {
      await h.storeMembers(...memberAccounts());
      await h.prepareLedger(CONTRACT_LEDGER_INDEXES);
      await h.storeLedgerRows(...Object.values(rows), ...extra);
    }

    describe('findAccount', () => {
      it('answers the account with that id, with only its RevenueCat id and erasure time as stored (clause: _id; decoys: the other accounts)', async () => {
        await seed();
        const x = await h.memberDataPort().findAccount(X);
        expectExactPortRow(
          x,
          options.omitUsersNullMarkers
            ? ['revenuecat_app_user_id']
            : ['revenuecat_app_user_id', 'anonymized_at'],
        );
        expect(x).toStrictEqual(
          options.omitUsersNullMarkers
            ? { revenuecat_app_user_id: rc(31) }
            : {
                revenuecat_app_user_id: rc(31),
                anonymized_at: null,
              },
        );
        await expect(h.memberDataPort().findAccount(Y)).resolves.toStrictEqual({
          revenuecat_app_user_id: rc(32),
          anonymized_at: at('2026-11-03T00:00:00.000Z'),
        });
        await expect(h.memberDataPort().findAccount(Z)).resolves.toStrictEqual(
          {},
        );
      });

      it('answers null when no account has the id', async () => {
        await seed();
        await expect(
          h.memberDataPort().findAccount(hexOf(3, 9)),
        ).resolves.toBeNull();
      });

      it('rejects when the store is down, instead of answering null', async () => {
        await expect(
          h.brokenMemberDataPort().findAccount(X),
        ).rejects.toBeDefined();
      });
    });

    describe('the member rows', () => {
      const xRows = [rows.both, rows.linkOnly, rows.idOnly, rows.nullLink];

      it('selects the rows linked to the member or holding its RevenueCat id, minus rows linked to another account (each $or branch and each $in value alone; decoys: another link, another id, no ids, an empty id)', async () => {
        await seed();
        const read = await h.memberDataPort().memberRowsOldestFirst(X_KEY);
        expect(ids(read)).toStrictEqual(ids(xRows));
        expect(await h.memberDataPort().countMemberRows(X_KEY)).toBe(
          xRows.length,
        );
      });

      it('selects only linked rows for an account with no RevenueCat id, a blank one or one that is not text (no RevenueCat branch; decoys: rows with no id and an empty id)', async () => {
        await seed(
          ledgerRow(20, { user_id: oid(3, 3) }),
          ledgerRow(21, { user_id: oid(3, 3), app_user_id: '' }),
        );
        for (const revenueCatAppUserId of [undefined, null, '   ', '', 7]) {
          const read = await h
            .memberDataPort()
            .memberRowsOldestFirst(keyOf(Z, revenueCatAppUserId));
          expect(ids(read)).toStrictEqual([hexOf(4, 20), hexOf(4, 21)]);
          await expect(
            h.memberDataPort().countMemberRows(keyOf(Z, revenueCatAppUserId)),
          ).resolves.toBe(2);
        }
      });

      it('trims the RevenueCat id before it selects, and keeps its case (decoys: rows holding the id in capitals, and padded, with no link)', async () => {
        await seed(
          ledgerRow(23, { app_user_id: rc(31).toUpperCase() }),
          ledgerRow(24, { app_user_id: `  ${rc(31)}  ` }),
        );
        for (const asked of [rc(31), `  ${rc(31)}  `]) {
          const read = await h
            .memberDataPort()
            .memberRowsOldestFirst(keyOf(X, asked));
          expect(ids(read)).toStrictEqual(ids(xRows));
        }
        const upper = await h
          .memberDataPort()
          .memberRowsOldestFirst(keyOf(X, rc(31).toUpperCase()));
        expect(ids(upper)).toStrictEqual(
          ids([rows.both, rows.linkOnly]).concat(hexOf(4, 23)),
        );
      });

      it('answers each row with only the member-read fields, the id as text', async () => {
        await seed(
          ledgerRow(22, {
            user_id: oid(3, 1),
            app_user_id: rc(31),
            new_product_id: 'gogopass_yearly_thb_v2',
            reason: 'customer_support',
            is_family_share: false,
            purchased_at: at('2026-10-22T00:00:00.000Z'),
            expires_at: at('2026-11-22T00:00:00.000Z'),
          }),
        );
        const read = await h
          .memberDataPort()
          .memberRowsNewestFirst(X_KEY, 0, 1);
        expect(read).toHaveLength(1);
        expectExactPortRow(read[0], [
          '_id',
          'event_type',
          'observed_at',
          'product_id',
          'new_product_id',
          'period_type',
          'store',
          'environment',
          'price_minor',
          'currency',
          'reason',
          'is_family_share',
          'purchased_at',
          'expires_at',
        ]);
        expect(read[0]).toStrictEqual(
          view(
            ledgerRow(22, {
              new_product_id: 'gogopass_yearly_thb_v2',
              reason: 'customer_support',
              is_family_share: false,
              purchased_at: at('2026-10-22T00:00:00.000Z'),
              expires_at: at('2026-11-22T00:00:00.000Z'),
            }),
          ),
        );
        const oldest = await h.memberDataPort().memberRowsOldestFirst(X_KEY);
        expect(oldest[0]).toStrictEqual(view(rows.both));
        expectExactPortRow(oldest[0], Object.keys(view(rows.both)));
      });

      it('pages newest first, the higher id first at one instant, skipping and limiting', async () => {
        const tie = at('2026-10-15T00:00:00.000Z');
        const tiedLow = ledgerRow(30, { user_id: oid(3, 1), observed_at: tie });
        const tiedHigh = ledgerRow(31, {
          user_id: oid(3, 1),
          observed_at: tie,
        });
        await seed(tiedLow, tiedHigh);
        const newestFirst = [
          tiedHigh,
          tiedLow,
          rows.nullLink,
          rows.idOnly,
          rows.linkOnly,
          rows.both,
        ];
        await expect(
          h.memberDataPort().memberRowsNewestFirst(X_KEY, 0, 100).then(ids),
        ).resolves.toStrictEqual(ids(newestFirst));
        await expect(
          h.memberDataPort().memberRowsNewestFirst(X_KEY, 0, 2).then(ids),
        ).resolves.toStrictEqual(ids(newestFirst.slice(0, 2)));
        await expect(
          h.memberDataPort().memberRowsNewestFirst(X_KEY, 2, 3).then(ids),
        ).resolves.toStrictEqual(ids(newestFirst.slice(2, 5)));
        await expect(
          h.memberDataPort().memberRowsNewestFirst(X_KEY, 5, 3).then(ids),
        ).resolves.toStrictEqual(ids(newestFirst.slice(5)));
        await expect(
          h.memberDataPort().memberRowsNewestFirst(X_KEY, 6, 3),
        ).resolves.toStrictEqual([]);
      });

      it('exports oldest first, the lower id first at one instant, a row with no event time first', async () => {
        const tie = at('2026-10-15T00:00:00.000Z');
        const tiedLow = ledgerRow(30, { user_id: oid(3, 1), observed_at: tie });
        const tiedHigh = ledgerRow(31, {
          user_id: oid(3, 1),
          observed_at: tie,
        });
        const timeless = ledgerRow(32, { user_id: oid(3, 1) });
        delete timeless.observed_at;
        await seed(tiedHigh, tiedLow, timeless);
        await expect(
          h.memberDataPort().memberRowsOldestFirst(X_KEY).then(ids),
        ).resolves.toStrictEqual([
          idOf(timeless),
          ...ids(xRows),
          idOf(tiedLow),
          idOf(tiedHigh),
        ]);
        await expect(h.memberDataPort().countMemberRows(X_KEY)).resolves.toBe(
          7,
        );
        const newest = await h
          .memberDataPort()
          .memberRowsNewestFirst(X_KEY, 6, 1);
        expect(ids(newest)).toStrictEqual([idOf(timeless)]);
      });

      it('rejects when the store is down, instead of answering no rows or zero', async () => {
        await expect(
          h.brokenMemberDataPort().memberRowsNewestFirst(X_KEY, 0, 20),
        ).rejects.toBeDefined();
        await expect(
          h.brokenMemberDataPort().countMemberRows(X_KEY),
        ).rejects.toBeDefined();
        await expect(
          h.brokenMemberDataPort().memberRowsOldestFirst(X_KEY),
        ).rejects.toBeDefined();
      });
    });

    describe('firstTrialRow', () => {
      const trial = (n: number, day: string, fields: Row = {}): Row =>
        ledgerRow(n, {
          user_id: oid(3, 1),
          app_user_id: rc(31),
          period_type: 'trial',
          observed_at: at(`2026-09-${day}T00:00:00.000Z`),
          ...fields,
        });

      it("answers the member's earliest trial that is not sandbox, with only its id and event time (each clause; decoys: an earlier sandbox trial, an earlier paid row, another member's earlier trial, an earlier trial holding the member's RevenueCat id but linked to another account)", async () => {
        const wanted = trial(40, '10');
        await seed(
          trial(41, '01', { environment: 'sandbox' }),
          trial(42, '02', { period_type: 'normal' }),
          trial(43, '03', { user_id: oid(3, 2), app_user_id: rc(32) }),
          trial(45, '04', { user_id: oid(3, 2) }),
          trial(44, '20'),
          wanted,
        );
        const first = await h.memberDataPort().firstTrialRow(X_KEY);
        expectExactPortRow(first, ['_id', 'observed_at']);
        expect(first).toStrictEqual({
          _id: hexOf(4, 40),
          observed_at: at('2026-09-10T00:00:00.000Z'),
        });
      });

      it('counts a trial with no environment, and takes the lower id at one instant', async () => {
        await seed(
          trial(51, '05', { environment: undefined }),
          trial(50, '05', { environment: undefined }),
          trial(52, '04', { environment: 'sandbox' }),
        );
        await expect(
          h.memberDataPort().firstTrialRow(X_KEY),
        ).resolves.toStrictEqual({
          _id: hexOf(4, 50),
          observed_at: at('2026-09-05T00:00:00.000Z'),
        });
      });

      it('finds a trial through the RevenueCat branch alone, and answers null for a member with none', async () => {
        await seed(
          trial(60, '06', { user_id: undefined }),
          trial(61, '01', { user_id: oid(3, 2), app_user_id: rc(32) }),
        );
        await expect(
          h.memberDataPort().firstTrialRow(X_KEY),
        ).resolves.toStrictEqual({
          _id: hexOf(4, 60),
          observed_at: at('2026-09-06T00:00:00.000Z'),
        });
        await expect(
          h.memberDataPort().firstTrialRow(keyOf(Z, undefined)),
        ).resolves.toBeNull();
      });

      it('finds an earlier trial through the member link alone, under an older RevenueCat id', async () => {
        await seed(
          trial(60, '06', { user_id: undefined }),
          trial(62, '02', { app_user_id: OLD_X_RC }),
        );
        await expect(
          h.memberDataPort().firstTrialRow(X_KEY),
        ).resolves.toStrictEqual({
          _id: hexOf(4, 62),
          observed_at: at('2026-09-02T00:00:00.000Z'),
        });
      });

      it('rejects when the store is down, instead of answering null', async () => {
        await expect(
          h.brokenMemberDataPort().firstTrialRow(X_KEY),
        ).rejects.toBeDefined();
      });
    });

    describe('memberActivityRows and countMemberActivityRows (#4069 S1d)', () => {
      it('filters by member read rules, eventTypes, valid observed_at date range, and limit', async () => {
        const renewal = ledgerRow(70, {
          user_id: oid(3, 1),
          app_user_id: rc(31),
          event_type: 'renewal',
          observed_at: at('2026-10-10T00:00:00.000Z'),
          product_id: 'gogopass_monthly',
          store: 'app_store',
        });
        const cancelGrace = ledgerRow(71, {
          user_id: undefined,
          app_user_id: rc(31),
          event_type: 'cancel',
          reason: 'billing_error',
          observed_at: at('2026-10-12T00:00:00.000Z'),
          store: 'play_store',
        });
        const otherMemberSameRc = ledgerRow(72, {
          user_id: oid(3, 2),
          app_user_id: rc(31),
          event_type: 'renewal',
          observed_at: at('2026-10-11T00:00:00.000Z'),
        });
        const timeless = ledgerRow(73, {
          user_id: oid(3, 1),
          event_type: 'renewal',
        });
        delete timeless.observed_at;
        await seed(renewal, cancelGrace, otherMemberSameRc, timeless);

        const filter = {
          eventTypes: ['renewal', 'cancel'] as const,
          start: at('2026-10-10T00:00:00.000Z'),
          endExclusive: at('2026-10-13T00:00:00.000Z'),
        };
        const rows = await h
          .memberDataPort()
          .memberActivityRows(X_KEY, filter, 1);
        expect(ids(rows)).toStrictEqual([idOf(cancelGrace)]);
        expectExactPortRow(rows[0], Object.keys(view(cancelGrace)));
        await expect(
          h.memberDataPort().countMemberActivityRows(X_KEY, filter),
        ).resolves.toBe(2);
      });

      it('matches search across store labels, reason with spaces, sandbox, id, and titleMatchedEventTypes', async () => {
        const renewal = ledgerRow(80, {
          user_id: oid(3, 1),
          event_type: 'renewal',
          store: 'rc_billing',
          product_id: 'gogopass_web',
          observed_at: at('2026-10-10T00:00:00.000Z'),
        });
        const cancelSandbox = ledgerRow(81, {
          user_id: oid(3, 1),
          event_type: 'cancel',
          store: 'app_store',
          reason: 'billing_error',
          environment: 'sandbox',
          observed_at: at('2026-10-11T00:00:00.000Z'),
        });
        await seed(renewal, cancelSandbox);

        const byStoreToken = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: ['renewal', 'cancel'],
            search: 'Web',
            storeTokensMatchingSearch: ['rc_billing'],
          },
          10,
        );
        expect(ids(byStoreToken)).toStrictEqual([idOf(renewal)]);

        const bySpacedReason = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: ['renewal', 'cancel'],
            search: 'billing error',
          },
          10,
        );
        expect(ids(bySpacedReason)).toStrictEqual([idOf(cancelSandbox)]);

        const bySandbox = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: ['renewal', 'cancel'],
            search: 'sandbox',
          },
          10,
        );
        expect(ids(bySandbox)).toStrictEqual([idOf(cancelSandbox)]);

        const byId = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: ['renewal', 'cancel'],
            search: idOf(renewal).toUpperCase(),
          },
          10,
        );
        expect(ids(byId)).toStrictEqual([idOf(renewal)]);

        const byTitle = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: ['renewal', 'cancel'],
            search: 'cancelled',
            titleMatchedEventTypes: ['cancel'],
          },
          10,
        );
        expect(ids(byTitle)).toStrictEqual([idOf(cancelSandbox)]);
      });

      it('matches GoGoPass trial started without over-matching hidden normal period, rc_billing, or unknown store', async () => {
        const trialStart = ledgerRow(82, {
          user_id: oid(3, 1),
          event_type: 'initial',
          period_type: 'trial',
          store: 'app_store',
          product_id: 'gp_m',
          observed_at: at('2026-10-12T00:00:00.000Z'),
        });
        const paidStart = ledgerRow(83, {
          user_id: oid(3, 1),
          event_type: 'initial',
          period_type: 'normal',
          store: 'rc_billing',
          product_id: 'gp_m',
          observed_at: at('2026-10-13T00:00:00.000Z'),
        });
        const unknownTransfer = ledgerRow(84, {
          user_id: oid(3, 1),
          event_type: 'transfer',
          period_type: 'normal',
          store: 'unknown',
          product_id: 'gp_m',
          observed_at: at('2026-10-14T00:00:00.000Z'),
        });
        const customStore = ledgerRow(85, {
          user_id: oid(3, 1),
          event_type: 'renewal',
          period_type: 'normal',
          store: 'custom_partner_store',
          product_id: 'gp_m',
          observed_at: at('2026-10-15T00:00:00.000Z'),
        });
        await seed(trialStart, paidStart, unknownTransfer, customStore);

        const mapped = [
          'app_store',
          'mac_app_store',
          'play_store',
          'stripe',
          'promotional',
          'amazon',
          'rc_billing',
        ];
        const allTypes = ['initial', 'renewal', 'transfer'] as const;

        // "trial started" matches only the trial initial row.
        const trialSearch = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: allTypes,
            search: 'trial started',
            mappedStoreTokens: mapped,
            matchTrialStart: true,
          },
          10,
        );
        expect(ids(trialSearch)).toStrictEqual([idOf(trialStart)]);

        // "GoGoPass started" matches non-trial initial only (not "GoGoPass trial started").
        const startedSearch = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: allTypes,
            search: 'GoGoPass started',
            mappedStoreTokens: mapped,
            titleMatchedEventTypes: ['initial'],
          },
          10,
        );
        expect(ids(startedSearch)).toStrictEqual([idOf(paidStart)]);

        // Searching "billing" must NOT false-match rc_billing (which displays as "Web").
        const billingSearch = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: allTypes,
            search: 'billing',
            mappedStoreTokens: mapped,
          },
          10,
        );
        expect(ids(billingSearch)).toStrictEqual([]);

        // Searching "normal" or "unknown" must NOT false-match hidden normal period or unknown store.
        const normalSearch = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: allTypes,
            search: 'normal',
            mappedStoreTokens: mapped,
          },
          10,
        );
        expect(ids(normalSearch)).toStrictEqual([]);
        const unknownSearch = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: allTypes,
            search: 'unknown',
            mappedStoreTokens: mapped,
          },
          10,
        );
        expect(ids(unknownSearch)).toStrictEqual([]);

        // Unmapped store renders underscores as spaces and matches spaced search.
        const customSearch = await h.memberDataPort().memberActivityRows(
          X_KEY,
          {
            eventTypes: allTypes,
            search: 'custom partner',
            mappedStoreTokens: mapped,
          },
          10,
        );
        expect(ids(customSearch)).toStrictEqual([idOf(customStore)]);
      });

      it('rejects when the store is down', async () => {
        const filter = { eventTypes: ['renewal'] as const };
        await expect(
          h.brokenMemberDataPort().memberActivityRows(X_KEY, filter, 10),
        ).rejects.toBeDefined();
        await expect(
          h.brokenMemberDataPort().countMemberActivityRows(X_KEY, filter),
        ).rejects.toBeDefined();
      });
    });
  });
}
