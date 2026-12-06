import mongoose, { Types, type Connection } from 'mongoose';

import {
  SpendBankConnection,
  SpendBankConnectionSchema,
} from 'src/spend-data/schemas/spend-bank-connection.schema';
import {
  SpendCategory,
  SpendCategorySchema,
} from 'src/spend-data/schemas/spend-category.schema';
import {
  SpendImportJob,
  SpendImportJobSchema,
} from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx, SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import {
  SpendWallet,
  SpendWalletSchema,
} from 'src/spend-data/schemas/spend-wallet.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import type { SaltEdgeCustomerClient } from './salt-edge-customer.client';
import { MongoSpendDataErasureAdapter } from './spend-data-erasure.mongo.adapter';
import { SpendDataErasureService } from './spend-data-erasure.service';

/**
 * #6834 step 2: the GoGoSpend purge that account erasure runs, on a real
 * MongoDB replica set, after it moved out of the removed module.
 *
 * Rows are stored through the collection names the five schemas declare, so a
 * schema that moved to another collection fails here. Another member's rows
 * are stored first in every collection: a filter that lost `user_id` would
 * reach them before the wanted rows. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS = [
  'spend_import_jobs',
  'spend_txs',
  'spend_wallets',
  'spend_categories',
  'spend_bank_connections',
] as const;

describeLocalMongo('SpendDataErasureService on a real MongoDB (#6834)', () => {
  jest.setTimeout(60_000);
  const database = `spend_data_erasure_6834_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let service: SpendDataErasureService;
  /** What Salt Edge was asked, and what the member's rows held at the time. */
  let revoked: Array<{ customerId: string; connectionRowsLeft: number }>;
  /** The replies to update commands on the import jobs. */
  let jobUpdates: Array<{ n: number; nModified: number }>;

  const member = new Types.ObjectId();
  const other = new Types.ObjectId();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    const models = [
      connection.model(SpendImportJob.name, SpendImportJobSchema),
      connection.model(SpendTx.name, SpendTxSchema),
      connection.model(SpendWallet.name, SpendWalletSchema),
      connection.model(SpendCategory.name, SpendCategorySchema),
      connection.model(SpendBankConnection.name, SpendBankConnectionSchema),
    ];
    // The collections and their indexes as production has them.
    for (const model of models) {
      await model.createCollection();
      await model.createIndexes();
    }
    expect(models.map((model) => model.collection.name)).toEqual([
      ...COLLECTIONS,
    ]);

    const updateRequests = new Set<number>();
    const client = connection.getClient();
    client.on('commandStarted', (event) => {
      if (
        event.commandName === 'update' &&
        event.command.update === 'spend_import_jobs'
      ) {
        updateRequests.add(event.requestId);
      }
    });
    client.on('commandSucceeded', (event) => {
      if (!updateRequests.delete(event.requestId)) return;
      const reply = event.reply as { n: number; nModified: number };
      jobUpdates.push({ n: reply.n, nModified: reply.nModified });
    });

    const saltEdge = {
      isConfigured: () => true,
      deleteCustomer: async (customerId: string) => {
        revoked.push({
          customerId,
          connectionRowsLeft: await connection
            .collection('spend_bank_connections')
            .countDocuments({ user_id: member }),
        });
        return true;
      },
    } as unknown as SaltEdgeCustomerClient;
    service = new SpendDataErasureService(
      new MongoSpendDataErasureAdapter(
        models[0] as never,
        models[2] as never,
        models[3] as never,
        models[1] as never,
        models[4] as never,
      ),
      saltEdge,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  /**
   * One member's rows in every collection, as the import and bank link left
   * them. A member holds at most one queued or running job (a partial unique
   * index), so the in-flight job is `inFlight`, beside a finished and a
   * failed one that the purge must not mark.
   */
  function rowsOf(
    userId: Types.ObjectId,
    customerPrefix: string,
    inFlight: 'queued' | 'running',
  ) {
    return {
      spend_import_jobs: [
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          status: inFlight,
          import_hash: `${customerPrefix}-in-flight`,
          payload: Buffer.from('date,amount\n'),
        },
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          status: 'succeeded',
          import_hash: `${customerPrefix}-done`,
        },
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          status: 'failed',
          error_code: 'EMPTY',
          import_hash: `${customerPrefix}-failed`,
        },
      ],
      spend_txs: [
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          fingerprint: `${customerPrefix}-tx`,
          amount_minor: 12050,
          type: 'expense',
          source: 'manual',
        },
      ],
      spend_wallets: [
        { _id: new Types.ObjectId(), user_id: userId, name: 'Cash' },
      ],
      spend_categories: [
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          name: 'Food',
          type: 'expense',
        },
      ],
      spend_bank_connections: [
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          saltedge_customer_id: `${customerPrefix}-cus-1`,
        },
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          saltedge_customer_id: `${customerPrefix}-cus-2`,
        },
      ],
    } as Record<(typeof COLLECTIONS)[number], Record<string, unknown>[]>;
  }

  async function seed() {
    for (const name of COLLECTIONS) {
      await connection.collection(name).deleteMany({});
    }
    revoked = [];
    jobUpdates = [];
    const others = rowsOf(other, 'other', 'queued');
    const mine = rowsOf(member, 'member', 'running');
    // The other member's rows first, in natural order before the wanted ones.
    for (const name of COLLECTIONS) {
      await connection.collection(name).insertMany(others[name]);
      await connection.collection(name).insertMany(mine[name]);
    }
    return { others };
  }

  /** A stored row with its binary payload read back as the Buffer we wrote. */
  function asWritten(row: Record<string, unknown>): Record<string, unknown> {
    const out = { ...row };
    const payload = out.payload as { _bsontype?: string; buffer?: Uint8Array };
    if (payload?._bsontype === 'Binary' && payload.buffer) {
      out.payload = Buffer.from(payload.buffer);
    }
    return out;
  }

  async function rowsLeft(userId: Types.ObjectId) {
    const left: Record<string, unknown[]> = {};
    for (const name of COLLECTIONS) {
      const rows = await connection
        .collection(name)
        .find({ user_id: userId })
        .sort({ _id: 1 })
        .toArray();
      left[name] = rows.map(asWritten);
    }
    return left;
  }

  it('erases the member from all five collections and leaves another member exactly as stored', async () => {
    const { others } = await seed();

    await service.purgeForUser(member);

    const mine = await rowsLeft(member);
    for (const name of COLLECTIONS) {
      expect({ [name]: mine[name] }).toEqual({ [name]: [] });
    }
    const theirs = await rowsLeft(other);
    for (const name of COLLECTIONS) {
      expect({ [name]: theirs[name] }).toEqual({
        [name]: [...others[name]].sort((a, b) =>
          String(a._id).localeCompare(String(b._id)),
        ),
      });
    }
  });

  it('marks only the member in-flight import jobs failed before deleting them', async () => {
    await seed();

    await service.purgeForUser(member);

    // The member's running job alone: not their finished or failed job, and
    // not the other member's queued job (still as stored, see the test above).
    expect(jobUpdates).toEqual([{ n: 1, nModified: 1 }]);
  });

  it('revokes each of the member Salt Edge customers once, while the rows that name them still exist', async () => {
    await seed();

    await service.purgeForUser(member);

    expect(revoked).toEqual([
      { customerId: 'member-cus-1', connectionRowsLeft: 2 },
      { customerId: 'member-cus-2', connectionRowsLeft: 2 },
    ]);
  });
});
