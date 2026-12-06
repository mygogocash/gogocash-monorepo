import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.mongo.adapter';
import { describeGoGoPassAccountLifecyclePortContract } from './gogopass-account-lifecycle.port.contract';

/**
 * #6399 Part 6: the GoGoPass erasure port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = '639906000000000000000001';

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

describeLocalMongo(
  'MongoGoGoPassAccountLifecycleAdapter on a real MongoDB (#6399)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_gogopass_lifecycle_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let memberships: Model<Membership>;
    let permits: Model<GoGoPassEnrollmentPermit>;
    let billing: Model<GoGoPassBillingEvent>;
    let brokenMemberships: Model<Membership>;
    let brokenPermits: Model<GoGoPassEnrollmentPermit>;
    let brokenBilling: Model<GoGoPassBillingEvent>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      memberships = connection.model(Membership.name, MembershipSchema);
      permits = connection.model(
        GoGoPassEnrollmentPermit.name,
        GoGoPassEnrollmentPermitSchema,
      );
      billing = connection.model(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
      );
      await memberships.createCollection();
      await permits.createCollection();
      await billing.createCollection();
      // The schemas' own indexes, the unique fences among them. Production
      // builds them by migration (`autoIndex: false`), and every GoGoPass
      // write checks for them first and fails closed without them
      // (`gogopass-index.contract.ts`), so a seed must be a row they let
      // production hold.
      await memberships.createIndexes();
      await permits.createIndexes();
      await billing.createIndexes();
      await createFailingView(
        connection,
        memberships.collection.name,
        'memberships_failing',
      );
      await createFailingView(
        connection,
        permits.collection.name,
        'permits_failing',
      );
      await createFailingView(
        connection,
        billing.collection.name,
        'billing_failing',
      );
      brokenMemberships = connection.model(
        `${Membership.name}Failing`,
        MembershipSchema,
        'memberships_failing',
      );
      brokenPermits = connection.model(
        `${GoGoPassEnrollmentPermit.name}Failing`,
        GoGoPassEnrollmentPermitSchema,
        'permits_failing',
      );
      brokenBilling = connection.model(
        `${GoGoPassBillingEvent.name}Failing`,
        GoGoPassBillingEventSchema,
        'billing_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const read = async (name: string) => {
      const docs = await connection.collection(name).find({}).toArray();
      return docs.map((doc) => {
        const row = { ...(doc as Record<string, unknown>) };
        delete row._id;
        delete row.__v;
        return row;
      });
    };

    describeGoGoPassAccountLifecyclePortContract('MongoDB', () => ({
      port: () =>
        new MongoGoGoPassAccountLifecycleAdapter(
          memberships as never,
          permits as never,
          billing as never,
        ),
      firstWriteFailsPort: () =>
        new MongoGoGoPassAccountLifecycleAdapter(
          {
            updateOne: async () => {
              throw new Error('mongo down');
            },
          } as never,
          permits as never,
          billing as never,
        ),
      reset: async () => {
        await memberships.deleteMany({});
        await permits.deleteMany({});
        await billing.deleteMany({});
      },
      stored: async () => ({
        memberships: await read(memberships.collection.name),
        permits: await read(permits.collection.name),
        billing: await read(billing.collection.name),
      }),
      storeMembership: async (row) => {
        await memberships.collection.insertOne(row as never);
      },
      storePermit: async (row) => {
        await permits.collection.insertOne(row as never);
      },
      storeBilling: async (row) => {
        await billing.collection.insertOne(row as never);
      },
      brokenPort: () =>
        new MongoGoGoPassAccountLifecycleAdapter(
          brokenMemberships as never,
          brokenPermits as never,
          brokenBilling as never,
        ),
    }));

    it('keeps the three collections', async () => {
      expect(memberships.collection.name).toBe('memberships');
      expect(permits.collection.name).toBe('gogopass_enrollment_permits');
      expect(billing.collection.name).toBe('gogopass_billing_events');
    });

    it('prepareAnonymization sends today five updates', async () => {
      const seen: unknown[] = [];
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        if (
          event.commandName !== 'update' ||
          !Array.isArray(event.command.updates)
        )
          return;
        const update = event.command.updates[0] as {
          q?: unknown;
          u?: unknown;
          multi?: unknown;
        };
        seen.push({
          collection: event.command.update,
          filter: plain(update.q),
          update: plain(update.u),
          multi: update.multi === true,
        });
      };
      connection.getClient().on('commandStarted', listener);
      try {
        await new MongoGoGoPassAccountLifecycleAdapter(
          memberships as never,
          permits as never,
          billing as never,
        ).prepareAnonymization(
          new Types.ObjectId(MEMBER),
          new Date('2026-11-16T05:00:00.000Z'),
          'rc-member-1',
        );
      } finally {
        connection.getClient().off('commandStarted', listener);
      }
      expect(
        seen.map((row) => (row as { collection: string }).collection),
      ).toEqual([
        'memberships',
        'gogopass_enrollment_permits',
        'gogopass_enrollment_permits',
        'gogopass_enrollment_permits',
        'gogopass_billing_events',
      ]);
      expect(seen[0]).toEqual(
        expect.objectContaining({
          filter: { source: 'revenuecat', user_id: { $oid: MEMBER } },
          multi: false,
        }),
      );
      expect(seen[4]).toEqual(
        expect.objectContaining({
          filter: {
            $or: [
              { user_id: { $oid: MEMBER } },
              { app_user_id: 'rc-member-1' },
            ],
          },
          update: { $unset: { app_user_id: '', user_id: '' } },
          multi: true,
        }),
      );
    });
  },
);
