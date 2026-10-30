import { MongoClient, ObjectId, type Db } from 'mongodb';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { buildWithdrawableUserConversionsFilter } from './conversion-user-id.util';

// Opt-in: CI has no Mongo. The main thread runs it on a local mongo:7 with
//   QA_LOCAL_MONGO_URI=mongodb://127.0.0.1:27017/?directConnection=true
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

/*
 * #3108 item 4 (the #4712 review L2): the withdraw gate's own filter against a
 * real Mongo, with the held-order switch on and off. The unit twin table checks
 * the rule against a hand-written matcher; this checks the server. The e2e
 * balance spec cannot build WithdrawService today, so this reads the filter
 * directly.
 */
suite(
  'the withdrawable filter leaves held orders out on a real Mongo (#3108 item 4)',
  () => {
    let client: MongoClient;
    let db: Db;
    const member = new ObjectId();

    beforeAll(async () => {
      client = new MongoClient(
        localMongoDatabaseUri(
          baseMongoUri!,
          `held_orders_${process.pid}_${Date.now()}`,
        ),
      );
      await client.connect();
      db = client.db();
    });

    afterAll(async () => {
      await db?.dropDatabase();
      await client?.close();
    });

    beforeEach(async () => {
      await db.dropDatabase();
      const order = (
        conversionId: number,
        fields: Record<string, unknown>,
      ) => ({
        conversion_id: conversionId,
        user_id: member,
        aff_sub1: `user_id:${member.toHexString()}`,
        conversion_status: 'approved',
        ...fields,
      });
      await db.collection('conversions').insertMany([
        // Held: flagged, and no open take-back line.
        order(1, { flagged: true }),
        order(2, { flagged: true, partner_reversal_open_at: null }),
        order(3, {
          flagged: true,
          partner_reversal_open_at: '2026-10-20T03:00:00.000Z',
        }),
        // Counted: the take-back line is open.
        order(4, {
          flagged: true,
          partner_reversal_open_at: new Date('2026-10-20T03:00:00.000Z'),
        }),
        // Counted: not flagged true.
        order(5, { flagged: false }),
        order(6, {}),
        order(7, { flagged: 'true' }),
        order(8, { flagged: 1 }),
        order(9, { flagged: null }),
        // Not approved: outside the balance either way.
        order(10, { conversion_status: 'quarantined', flagged: true }),
      ]);
    });

    const withdrawable = async (heldOrdersExcluded: boolean) =>
      (
        await db
          .collection('conversions')
          .find(
            buildWithdrawableUserConversionsFilter(
              member.toHexString(),
              null,
              heldOrdersExcluded,
            ) as never,
          )
          .project({ _id: 0, conversion_id: 1 })
          .sort({ conversion_id: 1 })
          .toArray()
      ).map((row) => row.conversion_id);

    it('given the switch on > then a flagged order whose take-back marker is missing, null or not a date is left out', async () => {
      await expect(withdrawable(true)).resolves.toEqual([4, 5, 6, 7, 8, 9]);
    });

    it('given the switch off > then every approved order counts, as before', async () => {
      await expect(withdrawable(false)).resolves.toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9,
      ]);
    });
  },
);
