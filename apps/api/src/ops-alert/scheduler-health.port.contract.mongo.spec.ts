import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import { describeSchedulerHealthPortContract } from './scheduler-health.port.contract';
import {
  SCHEDULED_FLOW_HEALTH_COLLECTION,
  ScheduledFlowHealth,
  ScheduledFlowHealthSchema,
} from './schemas/scheduled-flow-health.schema';
import {
  SchedulerHeartbeat,
  SchedulerHeartbeatSchema,
} from './schemas/scheduler-heartbeat.schema';

/**
 * #6401 Part 3: the scheduler-health port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const HEARTBEATS = 'scheduler_heartbeats';

describeLocalMongo(
  'MongoSchedulerHealthAdapter on a real MongoDB (#6401)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_scheduler_health_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let heartbeats: Model<SchedulerHeartbeat>;
    let flows: Model<ScheduledFlowHealth>;
    let brokenHeartbeats: Model<SchedulerHeartbeat>;
    let brokenFlows: Model<ScheduledFlowHealth>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      heartbeats = connection.model(
        SchedulerHeartbeat.name,
        SchedulerHeartbeatSchema,
      ) as never;
      flows = connection.model(
        ScheduledFlowHealth.name,
        ScheduledFlowHealthSchema,
      ) as never;
      await heartbeats.createCollection();
      await flows.createCollection();
      await heartbeats.createIndexes();
      await flows.createIndexes();
      await createFailingView(
        connection,
        HEARTBEATS,
        'scheduler_heartbeats_failing',
      );
      await createFailingView(
        connection,
        SCHEDULED_FLOW_HEALTH_COLLECTION,
        'scheduled_flow_health_failing',
      );
      brokenHeartbeats = connection.model(
        `${SchedulerHeartbeat.name}Failing`,
        SchedulerHeartbeatSchema,
        'scheduler_heartbeats_failing',
      ) as never;
      brokenFlows = connection.model(
        `${ScheduledFlowHealth.name}Failing`,
        ScheduledFlowHealthSchema,
        'scheduled_flow_health_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const stored = (name: string) =>
      connection
        .collection(name)
        .find({}, { projection: { __v: 0 } })
        .toArray();

    describeSchedulerHealthPortContract('MongoDB', () => ({
      port: () => new MongoSchedulerHealthAdapter(heartbeats, flows),
      reset: async () => {
        await heartbeats.deleteMany({});
        await flows.deleteMany({});
      },
      storedHeartbeats: () => stored(HEARTBEATS),
      storedFlows: () => stored(SCHEDULED_FLOW_HEALTH_COLLECTION),
      storeHeartbeat: async (row) => {
        await connection.collection(HEARTBEATS).insertOne({ ...row });
      },
      storeFlow: async (row) => {
        await connection
          .collection(SCHEDULED_FLOW_HEALTH_COLLECTION)
          .insertOne({ ...row });
      },
      brokenPort: () =>
        new MongoSchedulerHealthAdapter(brokenHeartbeats, brokenFlows),
    }));

    it('keeps the two collection names and their _id indexes', async () => {
      expect(heartbeats.collection.name).toBe(HEARTBEATS);
      expect(flows.collection.name).toBe(SCHEDULED_FLOW_HEALTH_COLLECTION);
      expect(await heartbeats.collection.indexes()).toEqual([
        expect.objectContaining({ key: { _id: 1 } }),
      ]);
      expect(await flows.collection.indexes()).toEqual([
        expect.objectContaining({ key: { _id: 1 } }),
      ]);
    });
  },
);
