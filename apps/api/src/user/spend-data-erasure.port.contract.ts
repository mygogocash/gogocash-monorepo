import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { SpendDataErasurePort } from './spend-data-erasure.port';

/**
 * The contract every SpendDataErasurePort adapter keeps (#6404 Part 7).
 *
 * Every case stores its decoys first: a row of THIRD (an id below the
 * member's), a row of OTHER (above it), and a row whose `user_id` is the
 * member's id as text, which no method may read, change or delete. Every
 * seed obeys the unique indexes the five schemas declare, so the MongoDB leg
 * holds only rows production could hold. Rows are compared as stored, by
 * `_id`; the port promises no order.
 *
 * What a failed `deleteAllForMember` leaves in the other collections is not
 * part of this contract (a later adapter may send the five deletes as one
 * batch). The MongoDB adapter's own answer to it is in
 * `describeMongoSpendDataErasureAdapter` below.
 */

/** The five collections, in the order main sends their deletes. */
export const SPEND_COLLECTIONS = [
  'spend_import_jobs',
  'spend_txs',
  'spend_wallets',
  'spend_categories',
  'spend_bank_connections',
] as const;
export type SpendCollection = (typeof SPEND_COLLECTIONS)[number];
export type SpendRow = Record<string, unknown> & { _id: Types.ObjectId };

export interface SpendDataErasureContractHarness {
  port(): SpendDataErasurePort;
  /**
   * The port with one collection's store down: every call that reaches it
   * rejects with an error the store raised, handed to `observeStoreError`
   * before the adapter sees it. The other four collections are the real ones.
   */
  brokenPort(
    collection: SpendCollection,
    observeStoreError: (error: Error) => void,
  ): SpendDataErasurePort;
  reset(): Promise<void>;
  /** Stores rows as given, outside the port. */
  store(collection: SpendCollection, ...rows: SpendRow[]): Promise<void>;
  /** Every row of the collection as stored, by `_id`, binary values as Buffers. */
  stored(collection: SpendCollection): Promise<SpendRow[]>;
}

const id = (n: number) =>
  new Types.ObjectId(`640407000000000000${n.toString(16).padStart(6, '0')}`);

const THIRD = id(0x10);
const MEMBER = id(0x20);
const OTHER = id(0x30);
const MEMBER_HEX = MEMBER.toHexString();

const EARLIER = new Date('2099-03-10T01:00:00.000Z');
const FINISHED = new Date('2099-03-10T03:07:00.000Z');
const PAYLOAD = () => Buffer.from('fx-payload');

/** Row ids: decoys get lower ids than the member's rows of the same case. */
let nextRow = 0x100;
const rowId = () => id(nextRow++);

function job(user_id: unknown, status: string, import_hash: string): SpendRow {
  return {
    _id: rowId(),
    user_id,
    mapper: null,
    import_hash,
    status,
    error_code: null,
    started_at: EARLIER,
    attempts: 1,
    finished_at: null,
    payload: PAYLOAD(),
    filename: 'fx.csv',
    createdAt: EARLIER,
    updatedAt: EARLIER,
  };
}

function connection(user_id: unknown, customer?: unknown): SpendRow {
  return {
    _id: rowId(),
    user_id,
    ...(customer === undefined ? {} : { saltedge_customer_id: customer }),
    connection_id: 'fx-conn',
    provider_code: 'fx_bank',
    createdAt: EARLIER,
    updatedAt: EARLIER,
  };
}

/** One row of the member (or a decoy) per collection, each unique-index-safe. */
function rowFor(collection: SpendCollection, user_id: unknown, label: string) {
  switch (collection) {
    case 'spend_import_jobs':
      return job(user_id, 'succeeded', `fx-hash-${label}`);
    case 'spend_txs':
      return {
        _id: rowId(),
        user_id,
        type: 'expense',
        amount_minor: 100,
        occurred_on: '2099-03-01',
        fingerprint: `fx-fp-${label}`,
        createdAt: EARLIER,
        updatedAt: EARLIER,
      };
    case 'spend_wallets':
      return {
        _id: rowId(),
        user_id,
        name: `fx-wallet-${label}`,
        createdAt: EARLIER,
        updatedAt: EARLIER,
      };
    case 'spend_categories':
      return {
        _id: rowId(),
        user_id,
        name: `fx-category-${label}`,
        type: 'expense',
        createdAt: EARLIER,
        updatedAt: EARLIER,
      };
    case 'spend_bank_connections':
      return connection(user_id, `fx-cus-${label}`);
  }
}

/** Stores the three decoys, then two rows of the member, in every collection. */
async function seedEveryCollection(h: SpendDataErasureContractHarness) {
  const decoys = new Map<SpendCollection, SpendRow[]>();
  for (const collection of SPEND_COLLECTIONS) {
    const rows = [
      rowFor(collection, THIRD, 'third'),
      rowFor(collection, OTHER, 'other'),
      rowFor(collection, MEMBER_HEX, 'hex'),
    ];
    decoys.set(collection, rows);
    await h.store(collection, ...rows);
    await h.store(
      collection,
      rowFor(collection, MEMBER, 'member-1'),
      rowFor(collection, MEMBER, 'member-2'),
    );
  }
  return decoys;
}

function isMember(row: SpendRow): boolean {
  return row.user_id instanceof Types.ObjectId && MEMBER.equals(row.user_id);
}

function byId(rows: SpendRow[]): SpendRow[] {
  return [...rows].sort((a, b) =>
    a._id.toHexString().localeCompare(b._id.toHexString()),
  );
}

export function describeSpendDataErasurePortContract(
  name: string,
  harness: () => SpendDataErasureContractHarness,
): void {
  describe(`SpendDataErasurePort contract: ${name}`, () => {
    let h: SpendDataErasureContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findSaltEdgeCustomerRefs', () => {
      it("answers the member's connections only, each exactly its id and customer id as stored", async () => {
        const decoys = [
          connection(THIRD, 'fx-cus-third'),
          connection(OTHER, 'fx-cus-other'),
          connection(MEMBER_HEX, 'fx-cus-hex'),
        ];
        const mine = [
          connection(MEMBER, 'fx-cus-02'),
          connection(MEMBER, ' fx-cus-p '),
          connection(MEMBER, '  '),
          connection(MEMBER, ''),
        ];
        await h.store('spend_bank_connections', ...decoys, ...mine);

        const refs = await h.port().findSaltEdgeCustomerRefs(MEMBER);

        expectPlainRow(refs);
        for (const ref of refs) {
          expect(Object.keys(ref).sort()).toStrictEqual([
            '_id',
            'saltedge_customer_id',
          ]);
        }
        expect(byId(refs as SpendRow[])).toEqual(
          mine.map((row) => ({
            _id: row._id,
            saltedge_customer_id: row.saltedge_customer_id,
          })),
        );
      });

      it('keeps a missing customer id missing', async () => {
        const decoy = connection(OTHER, 'fx-cus-other');
        const mine = connection(MEMBER);
        await h.store('spend_bank_connections', decoy, mine);

        const refs = await h.port().findSaltEdgeCustomerRefs(MEMBER);

        expect(refs).toHaveLength(1);
        expect(Object.keys(refs[0])).toStrictEqual(['_id']);
        expect(refs[0]._id).toEqual(mine._id);
      });

      it('keeps a null customer id null', async () => {
        const decoy = connection(OTHER, 'fx-cus-other');
        const mine = connection(MEMBER, null);
        await h.store('spend_bank_connections', decoy, mine);

        const refs = await h.port().findSaltEdgeCustomerRefs(MEMBER);

        expect(refs).toEqual([{ _id: mine._id, saltedge_customer_id: null }]);
        expect(refs[0]).toHaveProperty('saltedge_customer_id', null);
      });

      it('answers an empty list for a member with no connection', async () => {
        await h.store(
          'spend_bank_connections',
          connection(THIRD, 'fx-cus-third'),
          connection(OTHER, 'fx-cus-other'),
          connection(MEMBER_HEX, 'fx-cus-hex'),
        );

        await expect(
          h.port().findSaltEdgeCustomerRefs(MEMBER),
        ).resolves.toStrictEqual([]);
      });
    });

    describe('failInFlightImportJobs', () => {
      it.each(['running', 'queued'])(
        "marks the member's %s job failed at the instant given and removes its payload; every other job stays as stored",
        async (inFlight) => {
          const decoys = [
            job(THIRD, 'queued', 'fx-hash-third'),
            job(OTHER, 'running', 'fx-hash-other'),
            job(MEMBER_HEX, inFlight, 'fx-hash-hex'),
            job(MEMBER, 'succeeded', 'fx-hash-done'),
            job(MEMBER, 'failed', 'fx-hash-failed'),
          ];
          const mine = job(MEMBER, inFlight, 'fx-hash-mine');
          await h.store('spend_import_jobs', ...decoys, mine);

          const before = Date.now();
          await expect(
            h.port().failInFlightImportJobs(MEMBER, FINISHED),
          ).resolves.toBeUndefined();
          const after = Date.now();

          const stored = await h.stored('spend_import_jobs');
          const marked = stored.find((row) => mine._id.equals(row._id))!;
          const { updatedAt, ...rest } = marked;
          const { payload: _payload, updatedAt: _seededAt, ...expected } = mine;
          expect(rest).toEqual({
            ...expected,
            status: 'failed',
            error_code: 'ACCOUNT_DELETED',
            finished_at: FINISHED,
          });
          expect('payload' in marked).toBe(false);
          expect(updatedAt).toBeInstanceOf(Date);
          expect((updatedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
          expect((updatedAt as Date).getTime()).toBeLessThanOrEqual(after);
          expect(
            byId(stored.filter((row) => !mine._id.equals(row._id))),
          ).toEqual(decoys);
        },
      );

      it('changes nothing when the member has no queued or running job', async () => {
        const rows = [
          job(THIRD, 'queued', 'fx-hash-third'),
          job(OTHER, 'running', 'fx-hash-other'),
          job(MEMBER_HEX, 'running', 'fx-hash-hex'),
          job(MEMBER, 'succeeded', 'fx-hash-done'),
          job(MEMBER, 'failed', 'fx-hash-failed'),
        ];
        await h.store('spend_import_jobs', ...rows);

        await expect(
          h.port().failInFlightImportJobs(MEMBER, FINISHED),
        ).resolves.toBeUndefined();

        expect(await h.stored('spend_import_jobs')).toEqual(rows);
      });
    });

    describe('deleteAllForMember', () => {
      it("deletes the member's rows from all five collections and keeps every other row as stored", async () => {
        const decoys = await seedEveryCollection(h);

        await expect(
          h.port().deleteAllForMember(MEMBER),
        ).resolves.toBeUndefined();

        for (const collection of SPEND_COLLECTIONS) {
          expect({
            collection,
            rows: await h.stored(collection),
          }).toEqual({ collection, rows: decoys.get(collection) });
        }
      });

      it('resolves and changes nothing for a member with no row anywhere', async () => {
        const decoys = new Map<SpendCollection, SpendRow[]>();
        for (const collection of SPEND_COLLECTIONS) {
          const rows = [
            rowFor(collection, THIRD, 'third'),
            rowFor(collection, OTHER, 'other'),
            rowFor(collection, MEMBER_HEX, 'hex'),
          ];
          decoys.set(collection, rows);
          await h.store(collection, ...rows);
        }

        await expect(
          h.port().deleteAllForMember(MEMBER),
        ).resolves.toBeUndefined();

        for (const collection of SPEND_COLLECTIONS) {
          expect({
            collection,
            rows: await h.stored(collection),
          }).toEqual({ collection, rows: decoys.get(collection) });
        }
      });
    });

    describe('a store that is down', () => {
      const calls: Array<
        [
          string,
          SpendCollection,
          (port: SpendDataErasurePort) => Promise<unknown>,
        ]
      > = [
        [
          'findSaltEdgeCustomerRefs',
          'spend_bank_connections',
          (port) => port.findSaltEdgeCustomerRefs(MEMBER),
        ],
        [
          'failInFlightImportJobs',
          'spend_import_jobs',
          (port) => port.failInFlightImportJobs(MEMBER, FINISHED),
        ],
        ...SPEND_COLLECTIONS.map(
          (collection) =>
            [
              'deleteAllForMember',
              collection,
              (port: SpendDataErasurePort) => port.deleteAllForMember(MEMBER),
            ] as [
              string,
              SpendCollection,
              (port: SpendDataErasurePort) => Promise<unknown>,
            ],
        ),
      ];

      it('covers every method of the port', () => {
        const methods = Object.getOwnPropertyNames(
          Object.getPrototypeOf(h.port()),
        ).filter((key) => key !== 'constructor');
        expect([...new Set(calls.map(([method]) => method))].sort()).toEqual(
          methods.sort(),
        );
      });

      it.each(calls)(
        '%s rejects with the error the %s store raised',
        async (_method, collection, call) => {
          await seedEveryCollection(h);
          const observeStoreError = jest.fn<void, [Error]>();

          const operation = call(h.brokenPort(collection, observeStoreError));

          await expect(operation).rejects.toBeDefined();
          expect(observeStoreError).toHaveBeenCalledTimes(1);
          await expect(operation).rejects.toBe(
            observeStoreError.mock.calls[0][0],
          );
        },
      );

      it.each(SPEND_COLLECTIONS)(
        'deleteAllForMember with the %s store down rejects, and a call after it recovers leaves no member row',
        async (collection) => {
          const decoys = await seedEveryCollection(h);

          await expect(
            h
              .brokenPort(collection, () => undefined)
              .deleteAllForMember(MEMBER),
          ).rejects.toBeDefined();
          await expect(
            h.port().deleteAllForMember(MEMBER),
          ).resolves.toBeUndefined();

          for (const each of SPEND_COLLECTIONS) {
            const rows = await h.stored(each);
            expect({
              collection: each,
              members: rows.filter(isMember),
            }).toEqual({ collection: each, members: [] });
            expect(rows).toEqual(decoys.get(each));
          }
        },
      );
    });
  });
}

/**
 * What the MongoDB adapter promises beyond the shared contract. Both legs
 * run it, because both run the MongoDB adapter: the fake leg over in-memory
 * collections, the other over a replica set.
 *
 * - The five deletes start together: one refused delete rejects the call,
 *   and the other four still finish (main's `Promise.all`).
 * - A customer id stored as a number comes back as that number (a text
 *   column in another store could not hold it).
 */
export function describeMongoSpendDataErasureAdapter(
  name: string,
  harness: () => SpendDataErasureContractHarness,
): void {
  describe(`MongoSpendDataErasureAdapter beyond the contract: ${name}`, () => {
    let h: SpendDataErasureContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it.each(SPEND_COLLECTIONS)(
      'with the %s delete refused, the other four collections still lose the member rows',
      async (refused) => {
        const decoys = await seedEveryCollection(h);

        await expect(
          h.brokenPort(refused, () => undefined).deleteAllForMember(MEMBER),
        ).rejects.toBeDefined();

        const others = SPEND_COLLECTIONS.filter((each) => each !== refused);
        // Promise.all rejects at the first refusal; the others may still be
        // in flight, so give them a bounded time to finish.
        const left = async () =>
          Object.fromEntries(
            await Promise.all(
              others.map(async (each) => [
                each,
                (await h.stored(each)).filter(isMember).length,
              ]),
            ),
          ) as Record<string, number>;
        const deadline = Date.now() + 3_000;
        let remaining = await left();
        while (
          Object.values(remaining).some((count) => count > 0) &&
          Date.now() < deadline
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          remaining = await left();
        }
        expect(remaining).toEqual(
          Object.fromEntries(others.map((each) => [each, 0])),
        );
        for (const each of others) {
          expect(await h.stored(each)).toEqual(decoys.get(each));
        }
        expect((await h.stored(refused)).filter(isMember)).toHaveLength(2);
      },
    );

    it('answers a customer id stored as a number unconverted', async () => {
      const mine = connection(MEMBER, 4_404);
      await h.store('spend_bank_connections', mine);

      await expect(h.port().findSaltEdgeCustomerRefs(MEMBER)).resolves.toEqual([
        { _id: mine._id, saltedge_customer_id: 4_404 },
      ]);
    });
  });
}
