import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from 'src/user/schemas/mycashback-claim-otp.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdminMyCashbackClaimAdapter } from './admin-mycashback-claim.mongo.adapter';
import {
  describeAdminMyCashbackClaimPortContract,
  type AdminMyCashbackClaimContractHarness,
} from './admin-mycashback-claim.port.contract';

/**
 * #6405 Part Q1b, PR B: the MyCashback claim port's contract on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skipped without one).
 * The models are the schemas' own, on a connection that neither builds
 * indexes nor creates collections by itself; the codes' two unique fences
 * and the members' linked-account fence are built from the schemas. Rows go
 * in through the driver, as given, and are read back the same way, with
 * their stored types. The broken store is a view over each collection that
 * fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const LINKED_FENCE = 'uniq_user_mycashback_linked_id';
const HASH_FENCE = 'contract_unique_hash';

describeLocalMongo(
  'AdminMyCashbackClaimPort on a real MongoDB (#6405 Part Q1b)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_mycashback_claim_port_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let codes: Model<MyCashbackClaimOtp>;
    let members: Model<User>;
    let accounts: Model<UserMyCashback>;
    const broken: Record<string, Model<never>> = {};
    const downCodes = new Set<number>();
    const refusedCodeIndexes: string[] = [];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      codes = connection.model(
        MyCashbackClaimOtp.name,
        MyCashbackClaimOtpSchema,
      );
      members = connection.model(User.name, UserSchema);
      accounts = connection.model(UserMyCashback.name, UserMyCashbackSchema);
      await codes.createCollection();
      // Every code index the server accepts, one at a time: MongoDB refuses
      // `$ne` in a partial index (code 67), so the schema's live-contact
      // fence exists on no server, production included.
      for (const [key, options] of MyCashbackClaimOtpSchema.indexes()) {
        try {
          await codes.collection.createIndex(key as never, options as never);
        } catch (error) {
          if ((error as { code?: number }).code !== 67) throw error;
          refusedCodeIndexes.push(String(options.name));
        }
      }
      await members.createCollection();
      const linkedFence = UserSchema.indexes().find(
        ([, options]) => options.name === LINKED_FENCE,
      );
      if (!linkedFence) throw new Error(`the schema lost ${LINKED_FENCE}`);
      await members.collection.createIndex(
        linkedFence[0] as never,
        linkedFence[1] as never,
      );
      await accounts.createCollection();
      const models: Array<[string, Model<never>, mongoose.Schema]> = [
        [MyCashbackClaimOtp.name, codes as never, MyCashbackClaimOtpSchema],
        [User.name, members as never, UserSchema],
        [UserMyCashback.name, accounts as never, UserMyCashbackSchema],
      ];
      for (const [name, model, schema] of models) {
        const failing = `${model.collection.name}_failing`;
        await createFailingView(connection, model.collection.name, failing);
        broken[name] = connection.model(
          `${name}Failing`,
          schema,
          failing,
        ) as unknown as Model<never>;
      }
      const sample = async (run: () => PromiseLike<unknown>) => {
        const error = await Promise.resolve(run()).then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      // Reads and writes inside a transaction, on the driver's own session,
      // so the sample does not depend on the adapter under test.
      const inSession = async (
        work: (session: ClientSession) => Promise<unknown>,
      ) => {
        const session = await connection.startSession();
        try {
          await session.withTransaction(() => work(session));
        } finally {
          await session.endSession();
        }
      };
      const brokenCodes = broken[MyCashbackClaimOtp.name] as Model<
        Record<string, unknown>
      >;
      const brokenMembers = broken[User.name] as Model<Record<string, unknown>>;
      const brokenAccounts = broken[UserMyCashback.name];
      await sample(() => brokenCodes.find({}).lean().exec());
      await sample(() => brokenCodes.deleteMany({}).exec());
      await sample(() => brokenCodes.deleteOne({}).exec());
      await sample(() =>
        brokenCodes
          .findOneAndUpdate(
            { target: 'sample@example.invalid' },
            { $set: { attempts: 0 } },
            { upsert: true },
          )
          .exec(),
      );
      await sample(() => brokenAccounts.find({}).lean().exec());
      await sample(() =>
        brokenAccounts
          .find({})
          .collation({ locale: 'en', strength: 2 })
          .lean()
          .exec(),
      );
      await sample(() =>
        inSession((session) =>
          brokenMembers.findOne({}).session(session).lean().exec(),
        ),
      );
      await sample(() =>
        inSession((session) =>
          brokenMembers
            .updateOne(
              { _id: new Types.ObjectId() },
              { $set: { mycashback_linked_by: 'admin:sample' } },
              { session },
            )
            .exec(),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      model: Model<never>,
      rows: Array<{ _id: unknown }>,
    ) => {
      if (rows.length === 0) return;
      await model.collection.insertMany(rows as never[]);
    };
    const adapterOn = (
      otp: Model<never>,
      user: Model<never>,
      myCashback: Model<never>,
    ) =>
      new MongoAdminMyCashbackClaimAdapter(
        otp as never,
        user as never,
        myCashback as never,
      );

    const harness = (): AdminMyCashbackClaimContractHarness => ({
      port: () =>
        adapterOn(codes as never, members as never, accounts as never),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await codes.collection.dropIndex(HASH_FENCE).catch((error: unknown) => {
          if ((error as { code?: number }).code !== 27) throw error;
        });
        await codes.collection.deleteMany({});
        await members.collection.deleteMany({});
        await accounts.collection.deleteMany({});
      },
      storeCodes: (rows) => insert(codes as never, rows as never),
      storeMembers: (rows) => insert(members as never, rows as never),
      storeAccounts: (rows) => insert(accounts as never, rows as never),
      storedCodes: async () =>
        (await codes.collection.find().toArray()) as Array<
          Record<string, unknown>
        >,
      storedMembers: async () =>
        (await members.collection.find().toArray()) as Array<
          Record<string, unknown>
        >,
      removeCode: async (hex) => {
        await codes.collection.deleteOne({ _id: new Types.ObjectId(hex) });
      },
      fenceCodeHashes: async () => {
        await codes.collection.createIndex(
          { otpHash: 1 },
          { name: HASH_FENCE, unique: true },
        );
      },
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () =>
        adapterOn(
          broken[MyCashbackClaimOtp.name],
          broken[User.name],
          broken[UserMyCashback.name],
        ),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeAdminMyCashbackClaimPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it('reads and writes the collections the schemas name, behind their unique fences', async () => {
        expect(codes.collection.name).toBe('mycashbackclaimotps');
        expect(members.collection.name).toBe('users');
        expect(accounts.collection.name).toBe('usermycashbacks');
        const codeIndexes = await codes.collection.indexes();
        expect(
          codeIndexes.find(
            (index) => index.name === 'uniq_mycashback_claim_target',
          ),
        ).toMatchObject({
          key: { userId: 1, channel: 1, target: 1 },
          unique: true,
        });
        expect(refusedCodeIndexes).toEqual([
          'uniq_live_mycashback_claim_contact',
        ]);
        expect(
          codeIndexes.find(
            (index) => index.name === 'uniq_live_mycashback_claim_contact',
          ),
        ).toBeUndefined();
        const memberIndexes = await members.collection.indexes();
        expect(
          memberIndexes.find((index) => index.name === LINKED_FENCE),
        ).toMatchObject({ key: { mycashback_linked_ids: 1 }, unique: true });
      });
    });
  },
);
