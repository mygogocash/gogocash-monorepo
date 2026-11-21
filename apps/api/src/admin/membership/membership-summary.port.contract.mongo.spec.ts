import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { mongoFilter } from 'src/common/mongo-query';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import {
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
} from 'src/customer-billing/gogopass-index.contract';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  type LoggedCommand,
  transactionCommandLog,
} from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { MongoMembershipSummaryAdapter } from './membership-summary.mongo.adapter';
import type {
  MembershipSummaryMonth,
  MembershipSummaryPaidMembers,
} from './membership-summary.port';
import {
  describeMembershipSummaryPortContract,
  type LedgerState,
} from './membership-summary.port.contract';
import { Membership, MembershipSchema } from './schemas/membership.schema';

/**
 * #6402 Part 21b: the membership summary port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own (`memberships`, `gogopass_billing_events`)
 * with their indexes built, as the migration builds the ledger's. The broken
 * store is a view over each collection, which fails every read.
 *
 * The MongoDB-only cases below pin what the store-neutral contract cannot:
 * the collections and the ledger's indexes, what the index list answers for
 * each failure, and that every method sends, byte for byte, the command the
 * service sent before the move, compared as text in sent key order, with the
 * same answer.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;
type Filter = Record<string, any>;

const LEDGER = 'gogopass_billing_events';
const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

// Main's code, copied from `membership-summary.service.ts` at origin/main
// 2cf4666e3d: membershipListFilters (with requireObjectId's parse),
// membershipLeftFilter, membershipChargeMatch, and the reads of
// ledgerRecording, leftThisMonth and paidThisMonth.
type MonthBounds = { monthStart: Date; nextMonthStart: Date };
function mainLeftFilter({ monthStart, nextMonthStart }: MonthBounds): Filter {
  return {
    $or: [
      {
        status: 'expired',
        end_date: { $gte: monthStart, $lt: nextMonthStart },
      },
      {
        status: 'cancelled',
        cancelled_at: { $gte: monthStart, $lt: nextMonthStart },
      },
    ],
  };
}
function mainChargeMatch({ monthStart, nextMonthStart }: MonthBounds): Filter {
  return {
    event_type: { $in: ['initial', 'renewal'] },
    price_minor: { $gt: 0 },
    environment: 'production',
    $or: [
      { purchased_at: { $gte: monthStart, $lt: nextMonthStart } },
      {
        purchased_at: null,
        observed_at: { $gte: monthStart, $lt: nextMonthStart },
      },
    ],
  };
}
type ListQuery = {
  status?: string;
  autoRenew?: 'true' | 'false';
  tierId?: string;
};
/** Main's member filters for a query: the left frame's, and the paid frame's. */
function mainMembers(
  query: ListQuery,
  memberIds: Types.ObjectId[] | null,
): { left: Filter; paid: Filter } {
  const status: Filter = {};
  if (query.status) status.status = query.status;
  const rest: Filter = {};
  if (query.autoRenew === 'true') {
    rest.will_renew = true;
  } else if (query.autoRenew === 'false') {
    rest.will_renew = { $ne: true };
  }
  if (query.tierId) rest.tier_id = new Types.ObjectId(query.tierId);
  const scoped = memberIds ? { ...rest, user_id: { $in: memberIds } } : rest;
  return { left: scoped, paid: { ...status, ...scoped } };
}
/** The port's criteria for the same query, as the moved service builds them. */
function portMembers(
  query: ListQuery,
  memberIds: Types.ObjectId[] | null,
): { left: MembershipSummaryPaidMembers; paid: MembershipSummaryPaidMembers } {
  const status: { status?: string } = {};
  if (query.status) status.status = query.status;
  const rest: { renews?: boolean; tierId?: string } = {};
  if (query.autoRenew === 'true') {
    rest.renews = true;
  } else if (query.autoRenew === 'false') {
    rest.renews = false;
  }
  if (query.tierId)
    rest.tierId = new Types.ObjectId(query.tierId).toHexString();
  const scoped = memberIds
    ? { ...rest, memberIds: memberIds.map((id) => id.toHexString()) }
    : rest;
  return { left: scoped, paid: { ...status, ...scoped } };
}

describeLocalMongo(
  'MongoMembershipSummaryAdapter on a real MongoDB (#6402 Part 21b)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_membership_summary_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let memberships: Model<Membership>;
    let ledger: Model<GoGoPassBillingEvent>;
    let brokenMemberships: Model<Membership>;
    let brokenLedger: Model<GoGoPassBillingEvent>;
    /** The codes the failing views raise, sampled for each read. */
    const downCodes = new Set<number>();
    /** Whether the ledger is as `reset` leaves it: built, every index. */
    let ledgerBuilt = true;

    const collection = (name: string) => connection.collection(name);
    const setLedger = async (state: LedgerState, without?: string) => {
      await connection
        .db!.dropCollection(LEDGER)
        .catch((error: { code?: unknown }) => {
          if (error?.code !== 26) throw error;
        });
      if (state !== 'absent') await ledger.createCollection();
      if (state === 'built') {
        await ledger.createIndexes();
        if (without) await ledger.collection.dropIndex(without);
      }
      ledgerBuilt = state === 'built' && without === undefined;
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      memberships = connection.model(Membership.name, MembershipSchema);
      ledger = connection.model(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
      );
      await memberships.createCollection();
      await memberships.createIndexes();
      await setLedger('built');
      await createFailingView(connection, 'memberships', 'memberships_failing');
      await createFailingView(connection, LEDGER, `${LEDGER}_failing`);
      brokenMemberships = connection.model(
        `${Membership.name}Failing`,
        MembershipSchema,
        'memberships_failing',
      ) as unknown as Model<Membership>;
      brokenLedger = connection.model(
        `${GoGoPassBillingEvent.name}Failing`,
        GoGoPassBillingEventSchema,
        `${LEDGER}_failing`,
      ) as unknown as Model<GoGoPassBillingEvent>;
      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      await sample(() => brokenLedger.collection.indexes());
      await sample(() =>
        brokenMemberships
          .countDocuments({})
          .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
          .exec(),
      );
      await sample(() =>
        brokenLedger
          .aggregate([{ $match: {} }, { $group: { _id: '$user_id' } }], {
            maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS,
          })
          .exec(),
      );
      // A ledger that does not exist must never read as a store that is down.
      expect(downCodes.has(26)).toBe(false);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () =>
      new MongoMembershipSummaryAdapter(memberships, ledger);
    const reset = async () => {
      await collection('memberships').deleteMany({});
      if (ledgerBuilt) {
        await collection(LEDGER).deleteMany({});
      } else {
        await setLedger('built');
      }
    };
    const insert = async (rows: { memberships?: Row[]; ledger?: Row[] }) => {
      if (rows.memberships && rows.memberships.length > 0) {
        await collection('memberships').insertMany(rows.memberships);
      }
      if (rows.ledger && rows.ledger.length > 0) {
        await collection(LEDGER).insertMany(rows.ledger);
      }
    };

    describeMembershipSummaryPortContract('MongoDB', () => ({
      port: adapter,
      reset,
      insert,
      setLedger,
      idOf: (hex: string) => new Types.ObjectId(hex),
      idAt,
      brokenPort: () =>
        new MongoMembershipSummaryAdapter(brokenMemberships, brokenLedger),
      isStoreDownError: (error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);
      afterEach(() => {
        jest.restoreAllMocks();
      });

      const MONTH: MembershipSummaryMonth = {
        monthStart: new Date('2026-10-31T17:00:00.000Z'),
        nextMonthStart: new Date('2026-11-30T17:00:00.000Z'),
      };
      const IN_MONTH = new Date('2026-11-10T05:00:00.000Z');
      const membership = (n: number, fields: Row = {}): Row => ({
        _id: oid(0x300 + n),
        user_id: oid(0x200 + n),
        tier_id: oid(0x101),
        source: 'revenuecat',
        status: 'active',
        will_renew: true,
        end_date: new Date('2026-12-10T05:00:00.000Z'),
        cancelled_at: null,
        ...fields,
      });
      const charge = (n: number, fields: Row = {}): Row => ({
        _id: oid(0x400 + n),
        event_id: `synthetic-event-${n}`,
        event_type: 'renewal',
        store: 'app_store',
        store_transaction_id: `synthetic-transaction-${n}`,
        environment: 'production',
        price_minor: 4900,
        purchased_at: IN_MONTH,
        observed_at: IN_MONTH,
        ...fields,
      });
      /**
       * Memberships of members 1 to 6 across the statuses, tiers and renewals
       * the list filters, and charges for members 1, 2 (twice), 4 and 6, one
       * with no member link and one with a null link.
       */
      const world = async () => {
        await insert({
          memberships: [
            membership(1),
            membership(2, {
              status: 'expired',
              will_renew: false,
              end_date: IN_MONTH,
              tier_id: oid(0x102),
            }),
            membership(3, {
              status: 'cancelled',
              cancelled_at: IN_MONTH,
              will_renew: null,
            }),
            membership(4, { tier_id: oid(0x102), will_renew: false }),
            membership(5, { status: 'expired', end_date: IN_MONTH }),
            membership(6, { status: 'cancelled', cancelled_at: IN_MONTH }),
          ],
          ledger: [
            charge(1, { user_id: oid(0x201) }),
            charge(2, { user_id: oid(0x202), event_type: 'initial' }),
            charge(3, { user_id: oid(0x202) }),
            charge(4, { user_id: oid(0x204), purchased_at: null }),
            charge(6, { user_id: oid(0x206) }),
            charge(7, {}),
            charge(8, { user_id: null }),
          ],
        });
      };

      it("uses each model's own collection, the ledger with every index its writer needs", async () => {
        expect(memberships.collection.name).toBe('memberships');
        expect(ledger.collection.name).toBe(LEDGER);
        const indexes =
          (await ledger.collection.indexes()) as GoGoPassIndexInfo[];
        expect(indexes.map((index) => index.name)).toEqual([
          '_id_',
          ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map(
            (index) => index.name,
          ),
        ]);
        for (const required of GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES) {
          expect(
            indexes.some((index) => gogopassIndexMatches(index, required)),
          ).toBe(true);
        }
      });

      it.each([
        ['code 26 alone', { code: 26 }],
        [
          "codeName 'NamespaceNotFound' alone",
          { codeName: 'NamespaceNotFound' },
        ],
      ])(
        "answers 'missing' when the index list fails with %s",
        async (_label, fields) => {
          jest
            .spyOn(ledger.collection, 'indexes')
            .mockRejectedValueOnce(
              Object.assign(new Error('namespace missing'), fields),
            );
          await expect(adapter().listLedgerIndexes()).resolves.toBe('missing');
        },
      );

      it('rejects with the very failure when the index list fails for another reason', async () => {
        const failure = Object.assign(new Error('mongo down'), { code: 13 });
        jest.spyOn(ledger.collection, 'indexes').mockRejectedValueOnce(failure);
        await expect(adapter().listLedgerIndexes()).rejects.toBe(failure);
      });

      describe('sends, method by method, the command the service sent before the move', () => {
        /**
         * A command's text with each `$in` list in a fixed order: the paid
         * count's list is built from a `$group`, whose order the server does
         * not promise from one run to the next (the recordings keep sets the
         * same way). Every key keeps the order it was sent in.
         */
        const setsInOrder = (text: string): string => {
          const walk = (value: unknown): unknown => {
            if (Array.isArray(value)) return value.map(walk);
            if (value === null || typeof value !== 'object') return value;
            const out: Record<string, unknown> = {};
            for (const [key, inner] of Object.entries(value)) {
              out[key] =
                key === '$in' && Array.isArray(inner)
                  ? inner
                      .map(walk)
                      .sort((a, b) =>
                        JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
                      )
                  : walk(inner);
            }
            return out;
          };
          return JSON.stringify(walk(JSON.parse(text)));
        };
        /** The commands and the answer of `run`. */
        async function wire(
          run: () => Promise<unknown>,
        ): Promise<{ commands: string[]; answer: string; error?: string }> {
          const log = transactionCommandLog(() => connection);
          log.begin();
          let answer: unknown;
          let error: string | undefined;
          try {
            answer = await run();
          } catch (thrown) {
            error = `${(thrown as Error).name}`;
          }
          const commands = (log.end() as LoggedCommand[]).map((entry) =>
            'collection' in entry
              ? `${entry.op} ${entry.collection} ${entry.transaction} ${setsInOrder(entry.command)}`
              : entry.op,
          );
          return {
            commands,
            answer: JSON.stringify(answer ?? null),
            ...(error === undefined ? {} : { error }),
          };
        }

        const main = {
          indexes: async (): Promise<GoGoPassIndexInfo[] | false> => {
            try {
              return (await ledger.collection.indexes()) as GoGoPassIndexInfo[];
            } catch (error) {
              const mongoError = error as {
                code?: unknown;
                codeName?: unknown;
              };
              if (
                mongoError?.code === 26 ||
                mongoError?.codeName === 'NamespaceNotFound'
              ) {
                return false;
              }
              throw error;
            }
          },
          left: (members: Filter, month: MonthBounds): Promise<number> => {
            const leftMembers: Filter = {
              $and: [members, mainLeftFilter(month)],
            };
            return memberships
              .countDocuments(mongoFilter(leftMembers))
              .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
              .exec();
          },
          charged: async (month: MonthBounds): Promise<unknown[]> => {
            const charged = await ledger
              .aggregate<{ _id?: unknown }>(
                [
                  { $match: mainChargeMatch(month) },
                  { $group: { _id: '$user_id' } },
                ],
                { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
              )
              .exec();
            return charged.flatMap((group) =>
              group._id == null ? [] : [group._id],
            );
          },
          paid: (members: Filter, chargedIds: unknown[]): Promise<number> => {
            const chargedMembers: Filter = {
              $and: [members, { user_id: { $in: chargedIds } }],
            };
            return memberships
              .countDocuments(mongoFilter(chargedMembers))
              .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
              .exec();
          },
        };
        const ready = (indexes: GoGoPassIndexInfo[] | false | 'missing') =>
          Array.isArray(indexes) &&
          GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.every((required) =>
            indexes.some((index) => gogopassIndexMatches(index, required)),
          );

        it.each([
          ['a built ledger', 'built', undefined],
          ['a ledger without one index', 'built', 'gogopass_billing_app_user'],
          ['a ledger with no index of its own', 'bare', undefined],
          ['no ledger', 'absent', undefined],
        ] as Array<[string, LedgerState, string | undefined]>)(
          'the index list, for %s, and the readiness it gives',
          async (_label, state, without) => {
            await setLedger(state, without);
            let mainIndexes: GoGoPassIndexInfo[] | false = false;
            let portIndexes: GoGoPassIndexInfo[] | 'missing' = 'missing';
            const before = await wire(async () => {
              mainIndexes = await main.indexes();
              return mainIndexes;
            });
            const after = await wire(async () => {
              portIndexes = await adapter().listLedgerIndexes();
              return portIndexes;
            });
            expect(after.commands).toEqual(before.commands);
            expect(after.commands).toHaveLength(1);
            expect(ready(portIndexes)).toBe(ready(mainIndexes));
            expect(portIndexes === 'missing').toBe(mainIndexes === false);
            if (mainIndexes !== false) expect(after.answer).toBe(before.answer);
          },
        );

        it.each([
          ['no filter and no member scope', {}, null],
          ['renews', { autoRenew: 'true' }, null],
          [
            'every list filter and a member scope',
            { status: 'expired', autoRenew: 'false', tierId: idAt(0x102) },
            [oid(0x203), oid(0x201), oid(0x202)],
          ],
          [
            'a status and an empty member scope',
            { status: 'active' },
            [] as Types.ObjectId[],
          ],
          [
            'a tier given in upper case',
            { tierId: idAt(0x102).toUpperCase() },
            [oid(0x204)],
          ],
        ] as Array<[string, ListQuery, Types.ObjectId[] | null]>)(
          'the left count, the charged members and the paid count, for %s',
          async (_label, query, memberIds) => {
            await world();
            const mainFilters = mainMembers(query, memberIds);
            const portCriteria = portMembers(query, memberIds);
            const before = await wire(async () => {
              const left = await main.left(mainFilters.left, MONTH);
              const charged = await main.charged(MONTH);
              const paid =
                charged.length === 0
                  ? 0
                  : await main.paid(mainFilters.paid, charged);
              return { left, charged: charged.map(String).sort(), paid };
            });
            const after = await wire(async () => {
              const port = adapter();
              const left = await port.countLeftInMonth(
                portCriteria.left,
                MONTH,
              );
              const answered = await port.listChargedMemberIds(MONTH);
              const charged = answered.flatMap((id) =>
                id == null ? [] : [id],
              );
              const paid =
                charged.length === 0
                  ? 0
                  : await port.countChargedMembers(portCriteria.paid, charged);
              return { left, charged: [...charged].sort(), paid };
            });
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(3);
            expect(after.error).toBeUndefined();
          },
        );

        it('a month with no charge: the same two reads and no paid count', async () => {
          await world();
          const empty: MonthBounds = {
            monthStart: new Date('2026-08-31T17:00:00.000Z'),
            nextMonthStart: new Date('2026-09-30T17:00:00.000Z'),
          };
          const before = await wire(async () => ({
            left: await main.left({}, empty),
            charged: (await main.charged(empty)).map(String).sort(),
          }));
          const after = await wire(async () => ({
            left: await adapter().countLeftInMonth({}, empty),
            charged: await adapter().listChargedMemberIds(empty),
          }));
          expect(after).toStrictEqual(before);
          expect(after.commands).toHaveLength(2);
        });

        it('a member link stored as 24 hex characters of text: the same paid count as main', async () => {
          await insert({
            memberships: [membership(1), membership(2)],
            ledger: [
              charge(1, { user_id: idAt(0x201) }),
              charge(2, { user_id: oid(0x202) }),
            ],
          });
          const before = await wire(async () => {
            const charged = await main.charged(MONTH);
            return {
              charged: charged.map(String).sort(),
              paid: await main.paid({}, charged),
            };
          });
          const after = await wire(async () => {
            const charged = (
              await adapter().listChargedMemberIds(MONTH)
            ).flatMap((id) => (id == null ? [] : [id]));
            return {
              charged: [...charged].sort(),
              paid: await adapter().countChargedMembers({}, charged),
            };
          });
          expect(after).toStrictEqual(before);
          expect(JSON.parse(after.answer)).toEqual({
            charged: expect.arrayContaining([idAt(0x201), idAt(0x202)]),
            paid: 2,
          });
        });

        it('a member link stored as text that is no id: main and the port both fail the paid count before sending it (CastError on main, BSONError here)', async () => {
          await insert({
            memberships: [membership(1)],
            ledger: [charge(1, { user_id: 'not-a-member' })],
          });
          const before = await wire(async () => {
            const charged = await main.charged(MONTH);
            return main.paid({}, charged);
          });
          const after = await wire(async () => {
            const charged = (
              await adapter().listChargedMemberIds(MONTH)
            ).flatMap((id) => (id == null ? [] : [id]));
            return adapter().countChargedMembers({}, charged);
          });
          expect(after.commands).toEqual(before.commands);
          expect(after.commands).toHaveLength(1);
          expect(before.error).toBe('CastError');
          expect(after.error).toBe('BSONError');
        });
      });
    });
  },
);
