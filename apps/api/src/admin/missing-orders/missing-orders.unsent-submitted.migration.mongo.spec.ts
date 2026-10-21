import { MongoClient, ObjectId } from 'mongodb';

import {
  moveUnsentSubmittedClaimsToNew,
  type UnsentSubmittedClaimsCollection,
} from './missing-orders.unsent-submitted.migration';

const mongoUri = process.env.MISSING_ORDERS_NATIVE_MONGO_URI;
const describeNativeMongo = mongoUri ? describe : describe.skip;

describeNativeMongo(
  'moveUnsentSubmittedClaimsToNew against native MongoDB',
  () => {
    let client: MongoClient;

    beforeAll(async () => {
      client = new MongoClient(mongoUri!);
      await client.connect();
    });

    afterAll(async () => {
      if (client) {
        await client.db().dropDatabase();
        await client.close();
      }
    });

    it('given a mix of claims > then moves only Submitted ones with no send record, and a dry run moves none', async () => {
      const missionorders = client.db().collection('missionorders');
      const ids = {
        assignedFieldMissing: new ObjectId(),
        assignedFieldNull: new ObjectId(),
        legacyInvestigating: new ObjectId(),
        reallySubmitted: new ObjectId(),
        alreadyNew: new ObjectId(),
        approved: new ObjectId(),
        rejected: new ObjectId(),
      };
      await missionorders.insertMany([
        { _id: ids.assignedFieldMissing, status: 'under_review' },
        {
          _id: ids.assignedFieldNull,
          status: 'under_review',
          partner_submitted_at: null,
        },
        { _id: ids.legacyInvestigating, status: 'investigating' },
        {
          _id: ids.reallySubmitted,
          status: 'under_review',
          partner_submitted_at: new Date('2026-09-25T03:00:00.000Z'),
        },
        { _id: ids.alreadyNew, status: 'pending' },
        { _id: ids.approved, status: 'approved' },
        { _id: ids.rejected, status: 'rejected' },
      ]);
      const collection =
        missionorders as unknown as UnsentSubmittedClaimsCollection;
      const statuses = async () =>
        Object.fromEntries(
          (await missionorders.find({}).toArray()).map((row) => [
            String(row._id),
            row.status,
          ]),
        );
      const before = await statuses();

      const dryRun = await moveUnsentSubmittedClaimsToNew(collection, {
        apply: false,
      });
      expect(dryRun.matched).toBe(3);
      expect(await statuses()).toEqual(before);

      const applied = await moveUnsentSubmittedClaimsToNew(collection, {
        apply: true,
      });
      expect(applied).toMatchObject({ matched: 3, moved: 3 });
      expect(await statuses()).toEqual({
        ...before,
        [String(ids.assignedFieldMissing)]: 'pending',
        [String(ids.assignedFieldNull)]: 'pending',
        [String(ids.legacyInvestigating)]: 'pending',
      });
      expect(applied.affected).toEqual(
        expect.arrayContaining([
          {
            id: String(ids.legacyInvestigating),
            previous_status: 'investigating',
          },
        ]),
      );

      const again = await moveUnsentSubmittedClaimsToNew(collection, {
        apply: true,
      });
      expect(again).toMatchObject({ matched: 0, moved: 0 });
    });
  },
);
