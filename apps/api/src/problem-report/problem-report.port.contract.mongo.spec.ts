import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoProblemReportAdapter } from './problem-report.mongo.adapter';
import { describeProblemReportPortContract } from './problem-report.port.contract';
import {
  ProblemReportRecord,
  ProblemReportRecordSchema,
} from './schemas/problem-report-record.schema';
import {
  ProblemReportSettings,
  ProblemReportSettingsSchema,
} from './schemas/problem-report-settings.schema';

/**
 * #6400 Part 1: the problem report port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoProblemReportAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_problem_report_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let settings: Model<ProblemReportSettings>;
    let records: Model<ProblemReportRecord>;
    let brokenSettings: Model<ProblemReportSettings>;
    let brokenRecords: Model<ProblemReportRecord>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      settings = connection.model(
        ProblemReportSettings.name,
        ProblemReportSettingsSchema,
      ) as never;
      records = connection.model(
        ProblemReportRecord.name,
        ProblemReportRecordSchema,
      ) as never;
      await settings.createCollection();
      await records.createCollection();
      await createFailingView(
        connection,
        settings.collection.name,
        'problem_report_settings_failing',
      );
      await createFailingView(
        connection,
        records.collection.name,
        'problem_report_records_failing',
      );
      brokenSettings = connection.model(
        `${ProblemReportSettings.name}Failing`,
        ProblemReportSettingsSchema,
        'problem_report_settings_failing',
      ) as never;
      brokenRecords = connection.model(
        `${ProblemReportRecord.name}Failing`,
        ProblemReportRecordSchema,
        'problem_report_records_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const withoutTimes = (rows: Array<Record<string, unknown>>) =>
      rows.map((row) => {
        const copy = { ...row };
        delete copy.createdAt;
        delete copy.updatedAt;
        return copy;
      });
    // The settings row keeps its fixed id, which is part of what is pinned.
    const settingsRows = async () =>
      withoutTimes(
        await connection
          .collection(settings.collection.name)
          .find({}, { projection: { __v: 0 } })
          .toArray(),
      );

    describeProblemReportPortContract('MongoDB', () => ({
      port: () => new MongoProblemReportAdapter(settings, records),
      reset: async () => {
        await settings.deleteMany({});
        await records.deleteMany({});
      },
      storedSettings: settingsRows,
      storedRecords: async () =>
        withoutTimes(await storedRows(connection, records.collection.name)),
      storeSettingsRaw: async (row) => {
        await connection
          .collection(settings.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () =>
        new MongoProblemReportAdapter(brokenSettings, brokenRecords),
    }));

    it('keeps the two collection names the service always wrote to', () => {
      expect(settings.collection.name).toBe('problem_report_settings');
      expect(records.collection.name).toBe('problem_report_records');
    });
  },
);
