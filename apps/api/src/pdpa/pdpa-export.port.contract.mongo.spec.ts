import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
import {
  describePdpaExportPortContract,
  type ExportClaimStored,
  type ExportRequestSeed,
  type ExportRequestStored,
} from './pdpa-export.port.contract';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from './schemas/data-export-claim.schema';
import {
  DataExportRequest,
  DataExportRequestSchema,
} from './schemas/data-export-request.schema';

/**
 * #6399 Part 3: the export port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function asDate(value: unknown): string {
  return new Date(value as Date).toISOString();
}

function asId(value: unknown): string {
  return value instanceof Types.ObjectId ? value.toHexString() : String(value);
}

describeLocalMongo('MongoPdpaExportAdapter on a real MongoDB (#6399)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_pdpa_export_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let requests: Model<DataExportRequest>;
  let claims: Model<DataExportClaim>;
  let requestsDown: Model<DataExportRequest>;
  let claimsDown: Model<DataExportClaim>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    requests = connection.model(
      DataExportRequest.name,
      DataExportRequestSchema,
    );
    claims = connection.model(DataExportClaim.name, DataExportClaimSchema);
    await requests.createCollection();
    await claims.createCollection();
    await requests.createIndexes();
    await createFailingView(
      connection,
      requests.collection.name,
      'data_export_request_failing',
    );
    await createFailingView(
      connection,
      claims.collection.name,
      'data_export_claim_failing',
    );
    requestsDown = connection.model(
      'DataExportRequestFailing',
      DataExportRequestSchema,
      'data_export_request_failing',
    );
    claimsDown = connection.model(
      'DataExportClaimFailing',
      DataExportClaimSchema,
      'data_export_claim_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const requestRows = async (): Promise<ExportRequestStored[]> => {
    const docs = await connection
      .collection(requests.collection.name)
      .find({}, { sort: { _id: 1 } })
      .toArray();
    return docs.map((doc) => ({
      id: asId(doc._id),
      userId: asId(doc.userId),
      requestedAt: asDate(doc.requestedAt),
      status: String(doc.status),
      delivery: typeof doc.delivery === 'string' ? doc.delivery : null,
      sizeBytes: typeof doc.sizeBytes === 'number' ? doc.sizeBytes : null,
      mayHaveBeenDelivered:
        typeof doc.mayHaveBeenDelivered === 'boolean'
          ? doc.mayHaveBeenDelivered
          : null,
    }));
  };

  const claimRows = async (): Promise<ExportClaimStored[]> => {
    const docs = await connection
      .collection(claims.collection.name)
      .find({}, { sort: { _id: 1 } })
      .toArray();
    return docs.map((doc) => ({
      memberId: asId(doc._id),
      claimedAt: asDate(doc.claimedAt),
      token: String(doc.token),
    }));
  };

  describePdpaExportPortContract('MongoDB', () => ({
    port: () => new MongoPdpaExportAdapter(requests, claims),
    reset: async () => {
      await connection.collection(requests.collection.name).deleteMany({});
      await connection.collection(claims.collection.name).deleteMany({});
    },
    seedRequest: async (rows: readonly ExportRequestSeed[]) => {
      if (rows.length === 0) return;
      await connection.collection(requests.collection.name).insertMany(
        rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          userId: new Types.ObjectId(row.userId),
          requestedAt: new Date(row.requestedAt),
          status: row.status,
          ...(row.delivery ? { delivery: row.delivery } : {}),
          ...(row.sizeBytes === undefined ? {} : { sizeBytes: row.sizeBytes }),
          ...(row.mayHaveBeenDelivered === undefined
            ? {}
            : { mayHaveBeenDelivered: row.mayHaveBeenDelivered }),
          createdAt: new Date(row.requestedAt),
          updatedAt: new Date(row.requestedAt),
        })),
      );
    },
    seedClaim: async (row) => {
      await connection.collection(claims.collection.name).insertOne({
        _id: new Types.ObjectId(row.memberId),
        claimedAt: new Date(row.claimedAt),
        token: row.token,
      });
    },
    requests: requestRows,
    claims: claimRows,
    brokenPort: () => new MongoPdpaExportAdapter(requestsDown, claimsDown),
  }));

  it('keeps the export collections and the request indexes', async () => {
    expect(requests.collection.name).toBe('data-export-request');
    expect(claims.collection.name).toBe('data-export-claim');
    const indexes = await requests.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { _id: 1 } }),
        expect.objectContaining({ key: { userId: 1 } }),
        expect.objectContaining({ key: { requestedAt: 1 } }),
        expect.objectContaining({ key: { userId: 1, requestedAt: -1 } }),
      ]),
    );
    expect(await claims.collection.indexes()).toEqual([
      expect.objectContaining({ key: { _id: 1 } }),
    ]);
  });
});
