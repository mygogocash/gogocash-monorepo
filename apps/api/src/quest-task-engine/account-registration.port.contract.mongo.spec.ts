import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from 'src/legal-documents/schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from 'src/legal-documents/schemas/terms-decision.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAccountRegistrationAdapter } from './account-registration.mongo.adapter';
import {
  describeAccountRegistrationPortContract,
  type RegistrationStored,
} from './account-registration.port.contract';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * #6403 Part 4. The registration port on a real replica set
 * (`npm run test:mongo`). Skipped unless QA_LOCAL_MONGO_URI is loopback.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const USERS = 'users';
const TERMS = 'terms_acceptances';
const DECISIONS = 'terms_decisions';
const TRANSITIONS = 'quest_account_transitions';
const OUTBOX = 'quest_outbox';

/**
 * A stored row in extended JSON, as the contract compares it: an ObjectId
 * reads `{ $oid: hex }` and a Date `{ $date: iso }`, so a hex string the
 * adapter stores where it should store an ObjectId stays visible.
 */
function extendedJson(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (
    value &&
    typeof value === 'object' &&
    (value as { _bsontype?: string })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return { $oid: (value as { toHexString: () => string }).toHexString() };
  }
  if (Array.isArray(value)) return value.map(extendedJson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (key === '__v') continue;
      out[key] = extendedJson(inner);
    }
    return out;
  }
  return value;
}

describeLocalMongo(
  'MongoAccountRegistrationAdapter on a real MongoDB (#6403 Part 4)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_quest_registration_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<User>;
    let terms: Model<TermsAcceptance>;
    let decisions: Model<TermsDecision>;
    let transitions: Model<QuestAccountTransition>;
    let outbox: Model<QuestOutbox>;
    let broken: MongoAccountRegistrationAdapter;

    function failingModel<T>(
      name: string,
      schema: mongoose.Schema,
      view: string,
    ): Model<T> {
      const cloned = schema.clone();
      cloned.set('collection', view);
      return connection.model(name, cloned, view) as unknown as Model<T>;
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema, USERS);
      terms = connection.model(
        TermsAcceptance.name,
        TermsAcceptanceSchema,
        TERMS,
      );
      decisions = connection.model(
        TermsDecision.name,
        TermsDecisionSchema,
        DECISIONS,
      );
      transitions = connection.model(
        QuestAccountTransition.name,
        QuestAccountTransitionSchema,
        TRANSITIONS,
      );
      outbox = connection.model(QuestOutbox.name, QuestOutboxSchema, OUTBOX);
      for (const model of [users, terms, decisions, transitions, outbox]) {
        await model.createCollection();
        await model.createIndexes();
      }
      // Production phantoms. The schema does not declare them. The recorded
      // duplicate-email and duplicate-mobile steps depend on them, and so
      // does the contract's duplicate-email case.
      await users.collection.createIndex(
        { email: 1 },
        { unique: true, sparse: true, name: 'email_1' },
      );
      await users.collection.createIndex(
        { mobile: 1 },
        { unique: true, sparse: true, name: 'mobile_1' },
      );
      await createFailingView(connection, USERS, 'users_down');
      await createFailingView(connection, TERMS, 'terms_acceptances_down');
      await createFailingView(connection, DECISIONS, 'terms_decisions_down');
      await createFailingView(
        connection,
        TRANSITIONS,
        'quest_account_transitions_down',
      );
      await createFailingView(connection, OUTBOX, 'quest_outbox_down');
      broken = new MongoAccountRegistrationAdapter(
        failingModel('UserDown', UserSchema, 'users_down'),
        failingModel(
          'TermsDown',
          TermsAcceptanceSchema,
          'terms_acceptances_down',
        ),
        failingModel(
          'DecisionsDown',
          TermsDecisionSchema,
          'terms_decisions_down',
        ),
        failingModel(
          'TransitionsDown',
          QuestAccountTransitionSchema,
          'quest_account_transitions_down',
        ),
        failingModel('OutboxDown', QuestOutboxSchema, 'quest_outbox_down'),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    async function dump(name: string): Promise<Record<string, unknown>[]> {
      const rows = await connection.collection(name).find({}).toArray();
      return rows.map((row) => extendedJson(row) as Record<string, unknown>);
    }

    describeAccountRegistrationPortContract('MongoDB', () => ({
      port: () =>
        new MongoAccountRegistrationAdapter(
          users,
          terms,
          decisions,
          transitions,
          outbox,
        ),
      brokenPort: () => broken,
      reset: async () => {
        for (const name of [USERS, TERMS, DECISIONS, TRANSITIONS, OUTBOX]) {
          await connection.collection(name).deleteMany({});
        }
      },
      stored: async (): Promise<RegistrationStored> => ({
        users: await dump(USERS),
        terms: await dump(TERMS),
        decisions: await dump(DECISIONS),
        transitions: await dump(TRANSITIONS),
        outbox: await dump(OUTBOX),
      }),
      seedUser: async (row) => {
        await connection.collection(USERS).insertOne({
          ...row,
          _id: new Types.ObjectId(row._id),
        });
      },
      seedTerms: async (row) => {
        await connection.collection(TERMS).insertOne({
          ...row,
          user_id: new Types.ObjectId(String(row.user_id)),
          accepted_at: new Date(String(row.accepted_at)),
        });
      },
      transact: async <T>(fn: (tx: TransactionToken) => Promise<T>) => {
        const session = await connection.startSession();
        try {
          let result!: T;
          await session.withTransaction(async () => {
            result = await fn(mongoTokenFor(session));
          });
          return result;
        } finally {
          await session.endSession();
        }
      },
    }));

    it('keeps the registration collections and the unique keys', async () => {
      expect(users.collection.name).toBe(USERS);
      expect(terms.collection.name).toBe(TERMS);
      expect(decisions.collection.name).toBe(DECISIONS);
      expect(transitions.collection.name).toBe(TRANSITIONS);
      expect(outbox.collection.name).toBe(OUTBOX);
      const userIndexes = await users.collection.indexes();
      expect(userIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { id_firebase: 1 }, unique: true }),
          expect.objectContaining({
            name: 'email_1',
            key: { email: 1 },
            unique: true,
            sparse: true,
          }),
          expect.objectContaining({
            name: 'mobile_1',
            key: { mobile: 1 },
            unique: true,
            sparse: true,
          }),
        ]),
      );
      expect(await terms.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_user_terms_acceptance',
            unique: true,
          }),
        ]),
      );
      expect(await transitions.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_quest_account_transition_id',
            unique: true,
          }),
        ]),
      );
      expect(await outbox.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_quest_outbox_source_event',
            unique: true,
          }),
        ]),
      );
    });

    it("sends the firebase read with today's filter and no projection or sort", async () => {
      const commands: Record<string, unknown>[] = [];
      const onCommand = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        if (event.commandName === 'find' && event.command.find === USERS) {
          commands.push(event.command);
        }
      };
      connection.on('commandStarted', onCommand);
      try {
        const port = new MongoAccountRegistrationAdapter(
          users,
          terms,
          decisions,
          transitions,
          outbox,
        );
        await port.findUserByFirebase('firebase-missing', null);
      } finally {
        connection.off('commandStarted', onCommand);
      }
      expect(commands).toHaveLength(1);
      expect(commands[0]?.filter).toEqual({ id_firebase: 'firebase-missing' });
      expect(commands[0]?.projection ?? null).toBeNull();
      expect(commands[0]?.sort ?? null).toBeNull();
      expect(commands[0]?.limit).toBe(1);
    });
  },
);
