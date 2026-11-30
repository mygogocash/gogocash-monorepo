import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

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
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from './schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from './schemas/terms-decision.schema';

/**
 * #6396 Parts 7 and 8: the legal-documents port on a real throwaway replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The test-only unique key `addAcceptanceTimeFence` adds; `reset` drops it. */
const ACCEPTANCE_TIME_FENCE = 'contract_only_uniq_accepted_at';
const DECISION_TIME_FENCE = 'contract_only_uniq_decided_at';

describeLocalMongo(
  'MongoLegalDocumentsAdapter on a real MongoDB (#6396 Parts 7 and 8)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_legal_p7_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let documents: Model<LegalDocument>;
    let revisions: Model<LegalDocumentRevision>;
    let users: Model<User>;
    let acceptances: Model<TermsAcceptance>;
    let decisions: Model<TermsDecision>;
    let brokenDocuments: Model<LegalDocument>;
    let brokenRevisions: Model<LegalDocumentRevision>;
    let brokenUsers: Model<User>;
    let brokenAcceptances: Model<TermsAcceptance>;
    let brokenDecisions: Model<TermsDecision>;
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
      users = connection.model(User.name, UserSchema);
      acceptances = connection.model(
        TermsAcceptance.name,
        TermsAcceptanceSchema,
      );
      decisions = connection.model(TermsDecision.name, TermsDecisionSchema);
      for (const model of [
        documents,
        revisions,
        users,
        acceptances,
        decisions,
      ] as Model<any>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      const failing = async (
        model: Model<any>,
        name: string,
        schema: mongoose.Schema<any>,
      ): Promise<Model<any>> => {
        const view = `${model.collection.collectionName}_failing`;
        await createFailingView(
          connection,
          model.collection.collectionName,
          view,
        );
        return connection.model(name, schema, view);
      };
      brokenDocuments = await failing(
        documents,
        'LegalDocumentFailing',
        LegalDocumentSchema,
      );
      brokenRevisions = await failing(
        revisions,
        'LegalDocumentRevisionFailing',
        LegalDocumentRevisionSchema,
      );
      brokenUsers = await failing(users, 'UserFailing', UserSchema);
      brokenAcceptances = await failing(
        acceptances,
        'TermsAcceptanceFailing',
        TermsAcceptanceSchema,
      );
      brokenDecisions = await failing(
        decisions,
        'TermsDecisionFailing',
        TermsDecisionSchema,
      );
      transactions = new MongoTransactionAdapter(connection);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const rows = (name: string) =>
      connection.collection(name).find({}).toArray();

    describeLegalDocumentsPortContract('MongoDB', () => ({
      port: () =>
        new MongoLegalDocumentsAdapter(
          documents,
          revisions,
          users,
          acceptances,
          decisions,
        ),
      brokenPort: () =>
        new MongoLegalDocumentsAdapter(
          brokenDocuments,
          brokenRevisions,
          brokenUsers,
          brokenAcceptances,
          brokenDecisions,
        ),
      reset: async () => {
        await documents.deleteMany({});
        await revisions.deleteMany({});
        // Raw deletes: the decision schema refuses deleteMany by design.
        for (const name of ['users', 'terms_acceptances', 'terms_decisions']) {
          await connection.collection(name).deleteMany({});
        }
        for (const [name, index] of [
          ['terms_acceptances', ACCEPTANCE_TIME_FENCE],
          ['terms_decisions', DECISION_TIME_FENCE],
        ] as const) {
          const collection = connection.collection(name);
          if (await collection.indexExists(index)) {
            await collection.dropIndex(index);
          }
        }
      },
      seedDocument: async (doc) => {
        await connection.collection('legal_documents').insertOne(doc);
      },
      seedRevision: async (doc) => {
        await connection.collection('legal_document_revisions').insertOne(doc);
      },
      seedMember: async (doc) => {
        await connection.collection('users').insertOne(doc);
      },
      seedAcceptance: async (doc) => {
        await connection.collection('terms_acceptances').insertOne(doc);
      },
      seedDecision: async (doc) => {
        await connection.collection('terms_decisions').insertOne(doc);
      },
      storedDocuments: () => rows('legal_documents'),
      storedRevisions: () => rows('legal_document_revisions'),
      storedMembers: () => rows('users'),
      storedAcceptances: () => rows('terms_acceptances'),
      storedDecisions: () => rows('terms_decisions'),
      addAcceptanceTimeFence: async () => {
        await connection
          .collection('terms_acceptances')
          .createIndex(
            { accepted_at: 1 },
            { unique: true, name: ACCEPTANCE_TIME_FENCE },
          );
      },
      addDecisionTimeFence: async () => {
        await decisions.collection.createIndex(
          { decided_at: 1 },
          { unique: true, name: DECISION_TIME_FENCE },
        );
      },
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

    it('keeps the Terms acceptance unique key and the decision timelines, with no expiry index (#6396 Part 8)', async () => {
      const acceptanceIndexes = await acceptances.collection.indexes();
      const decisionIndexes = await decisions.collection.indexes();
      expect(acceptanceIndexes.map((index) => index.name).sort()).toEqual(
        ['_id_', 'uniq_user_terms_acceptance', 'user_id_1'].sort(),
      );
      expect(
        acceptanceIndexes.find(
          (index) => index.name === 'uniq_user_terms_acceptance',
        ),
      ).toMatchObject({
        key: { user_id: 1, version: 1, content_sha256: 1 },
        unique: true,
      });
      expect(decisionIndexes.map((index) => index.name).sort()).toEqual(
        [
          '_id_',
          'terms_decision_revision_summary',
          'terms_decision_user_timeline',
          'user_id_1',
        ].sort(),
      );
      expect(
        Object.fromEntries(
          decisionIndexes.map(({ name, key }) => [name, Object.entries(key)]),
        ),
      ).toMatchObject({
        terms_decision_user_timeline: [
          ['user_id', 1],
          ['decided_at', -1],
        ],
        terms_decision_revision_summary: [
          ['version', 1],
          ['decision', 1],
          ['decided_at', -1],
        ],
      });
      expect(decisionIndexes.some((index) => index.unique === true)).toBe(
        false,
      );
      expect(
        [...acceptanceIndexes, ...decisionIndexes].some(
          (index) => index.expireAfterSeconds !== undefined,
        ),
      ).toBe(false);
    });
  },
);
