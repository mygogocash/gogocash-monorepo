import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoLegalDocumentsAdapter } from './legal-documents.mongo.adapter';
import { describeLegalDocumentsPortContract } from './legal-documents.port.contract';
import {
  LegalDocument,
  LegalDocumentSchema,
} from './schemas/legal-document.schema';
import {
  LegalDocumentRevision,
  LegalDocumentRevisionSchema,
} from './schemas/legal-document-revision.schema';

/**
 * #6396 Part 7: the legal-documents port on a real throwaway replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoLegalDocumentsAdapter on a real MongoDB (#6396 Part 7)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_legal_p7_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let documents: Model<LegalDocument>;
    let revisions: Model<LegalDocumentRevision>;
    let brokenDocuments: Model<LegalDocument>;
    let brokenRevisions: Model<LegalDocumentRevision>;
    let transactions: MongoTransactionAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      documents = connection.model(LegalDocument.name, LegalDocumentSchema);
      revisions = connection.model(
        LegalDocumentRevision.name,
        LegalDocumentRevisionSchema,
      );
      await documents.createCollection();
      await revisions.createCollection();
      await documents.createIndexes();
      await revisions.createIndexes();
      await createFailingView(
        connection,
        documents.collection.collectionName,
        'legal_documents_failing',
      );
      await createFailingView(
        connection,
        revisions.collection.collectionName,
        'legal_document_revisions_failing',
      );
      brokenDocuments = connection.model(
        'LegalDocumentFailing',
        LegalDocumentSchema,
        'legal_documents_failing',
      );
      brokenRevisions = connection.model(
        'LegalDocumentRevisionFailing',
        LegalDocumentRevisionSchema,
        'legal_document_revisions_failing',
      );
      transactions = new MongoTransactionAdapter(connection);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeLegalDocumentsPortContract('MongoDB', () => ({
      port: () => new MongoLegalDocumentsAdapter(documents, revisions),
      brokenPort: () =>
        new MongoLegalDocumentsAdapter(brokenDocuments, brokenRevisions),
      reset: async () => {
        await documents.deleteMany({});
        await revisions.deleteMany({});
      },
      seedDocument: async (doc) => {
        await connection.collection('legal_documents').insertOne(doc);
      },
      seedRevision: async (doc) => {
        await connection.collection('legal_document_revisions').insertOne(doc);
      },
      storedDocuments: async () =>
        connection.collection('legal_documents').find({}).toArray(),
      storedRevisions: async () =>
        connection.collection('legal_document_revisions').find({}).toArray(),
      run: (fn) => transactions.run(fn),
    }));

    it('keeps the legal unique indexes and has no expiry index', async () => {
      const documentIndexes = await documents.collection.indexes();
      const revisionIndexes = await revisions.collection.indexes();
      expect(documentIndexes.map((index) => index.name).sort()).toEqual(
        [
          '_id_',
          'uniq_legal_document_slug',
          'uniq_legal_document_singleton_market',
        ].sort(),
      );
      expect(revisionIndexes.map((index) => index.name)).toEqual(
        expect.arrayContaining([
          'uniq_legal_document_version',
          'uniq_legal_publish_request_key',
          'uniq_editable_legal_draft_per_slug',
        ]),
      );
      expect(
        [...documentIndexes, ...revisionIndexes].some(
          (index) => index.expireAfterSeconds !== undefined,
        ),
      ).toBe(false);
    });
  },
);
