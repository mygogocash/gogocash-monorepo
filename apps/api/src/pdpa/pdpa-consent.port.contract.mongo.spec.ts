import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPdpaConsentAdapter } from './pdpa-consent.mongo.adapter';
import {
  describePdpaConsentPortContract,
  type ConsentSeed,
  type ConsentStored,
} from './pdpa-consent.port.contract';
import { PdpaConsent, PdpaConsentSchema } from './schemas/pdpa-consent.schema';

/**
 * #6399 Part 3: the consent port on a real MongoDB replica set.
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

describeLocalMongo('MongoPdpaConsentAdapter on a real MongoDB (#6399)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_pdpa_consent_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let consents: Model<PdpaConsent>;
  let broken: Model<PdpaConsent>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    consents = connection.model(PdpaConsent.name, PdpaConsentSchema);
    await consents.createCollection();
    await consents.createIndexes();
    await createFailingView(
      connection,
      consents.collection.name,
      'pdpa_consent_failing',
    );
    broken = connection.model(
      'PdpaConsentFailing',
      PdpaConsentSchema,
      'pdpa_consent_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const stored = async (): Promise<ConsentStored[]> => {
    const docs = await connection
      .collection(consents.collection.name)
      .find({}, { sort: { _id: 1 } })
      .toArray();
    return docs.map((doc) => ({
      id: asId(doc._id),
      consentId: String(doc.consentId),
      userId: doc.userId ? asId(doc.userId) : null,
      method: String(doc.method),
      purposes: (
        (doc.purposes as Array<{ purposeCode?: string; granted?: boolean }>) ??
        []
      ).map((purpose) => ({
        purposeCode: String(purpose.purposeCode),
        granted: purpose.granted === true,
      })),
      createdAt: asDate(doc.createdAt),
      locale: typeof doc.locale === 'string' ? doc.locale : null,
      policyVersion:
        typeof doc.policyVersion === 'number' ? doc.policyVersion : null,
    }));
  };

  describePdpaConsentPortContract('MongoDB', () => ({
    port: () => new MongoPdpaConsentAdapter(consents),
    reset: async () => {
      await connection.collection(consents.collection.name).deleteMany({});
    },
    seed: async (rows: readonly ConsentSeed[]) => {
      if (rows.length === 0) return;
      await connection.collection(consents.collection.name).insertMany(
        rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          consentId: row.consentId,
          ...(row.userId ? { userId: new Types.ObjectId(row.userId) } : {}),
          method: row.method,
          purposes: row.purposes,
          locale: row.locale,
          policyVersion: row.policyVersion,
          createdAt: new Date(row.createdAt),
          updatedAt: new Date(row.createdAt),
        })),
      );
    },
    stored,
    brokenPort: () => new MongoPdpaConsentAdapter(broken),
  }));

  it('keeps the consent collection and its indexes', async () => {
    expect(consents.collection.name).toBe('pdpa-consent');
    const indexes = await consents.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { _id: 1 } }),
        expect.objectContaining({ key: { consentId: 1 } }),
        expect.objectContaining({ key: { userId: 1 } }),
        expect.objectContaining({ key: { consentId: 1, createdAt: -1 } }),
        expect.objectContaining({
          key: { userId: 1, method: 1, createdAt: -1 },
        }),
      ]),
    );
  });
});
