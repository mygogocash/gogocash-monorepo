import mongoose, { type ConnectOptions, type Model } from 'mongoose';

import { mongooseConnectionOptions } from './mongoose-connection-options';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from './test-support/local-mongo-uri';
import {
  OPERATOR_ROWS,
  PROBE_SCHEMA_DEFINITION,
  probeDocument,
  withoutTrustedMarks,
} from './test-support/sanitize-filter-operators';

/**
 * Connection sanitizeFilter is the RED/GREEN contract for mongoose 9.11.4.
 * `npm test` skips this file. `npm run test:mongo -w gogocash-api` runs it
 * against the throwaway loopback replica set.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Probe = {
  email: string;
  status: string;
  label: string;
  quantity_used: number;
  quantity: number;
};

describeLocalMongo('mongoose connection sanitizeFilter (local Mongo)', () => {
  jest.setTimeout(20000);

  async function withProbe(
    options: ConnectOptions,
    run: (model: Model<Probe>) => Promise<void>,
  ): Promise<void> {
    const databaseName = `gogocash_sanitize_${process.pid}_${Date.now()}_${Math.random()
      .toString(16)
      .slice(2)}`;
    const connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(baseMongoUri!, databaseName),
        options,
      )
      .asPromise();
    try {
      const ProbeModel = connection.model<Probe>(
        'SanitizeProbe',
        new mongoose.Schema({
          // Mixed lets the wrapped `$eq` reach the server, so a green run
          // is a count of zero. A String path casts that object and throws.
          email: mongoose.Schema.Types.Mixed,
          status: mongoose.Schema.Types.Mixed,
          label: String,
          quantity_used: Number,
          quantity: Number,
        }),
      );
      await ProbeModel.create({
        email: 'member@example.com',
        status: 'ok',
        label: 'member',
        quantity_used: 0,
        quantity: 1,
      });
      await run(ProbeModel);
    } finally {
      await connection.dropDatabase();
      await connection.close();
    }
  }

  it('given sanitizeFilter off > then an untrusted $ne matches every document', async () => {
    await withProbe({ sanitizeFilter: false }, async (model) => {
      const matches = await model
        .countDocuments({ email: { $ne: null } })
        .exec();
      expect(matches).toBe(1);
    });
  });

  it('given the shared connection options > then an untrusted $ne matches nothing', async () => {
    expect(mongooseConnectionOptions.sanitizeFilter).toBe(true);
    await withProbe({ ...mongooseConnectionOptions }, async (model) => {
      const matches = await model
        .countDocuments({ email: { $ne: null } })
        .exec();
      expect(matches).toBe(0);
    });
  });

  it('given the shared connection options > then a String path rejects the wrapped operator', async () => {
    await withProbe({ ...mongooseConnectionOptions }, async (model) => {
      await expect(
        model.countDocuments({ label: { $ne: null } }).exec(),
      ).rejects.toThrow(/Cast to string failed/);
    });
  });

  it('given the shared connection options > then only a trusted $in matches', async () => {
    await withProbe({ ...mongooseConnectionOptions }, async (model) => {
      const untrusted = await model
        .countDocuments({ status: { $in: ['ok'] } })
        .exec();
      const trusted = await model
        .countDocuments({ status: mongoose.trusted({ $in: ['ok'] }) })
        .exec();
      expect(untrusted).toBe(0);
      expect(trusted).toBe(1);
    });
  });

  it('given the shared connection options > then an untrusted $expr throws and a trusted value matches', async () => {
    await withProbe({ ...mongooseConnectionOptions }, async (model) => {
      await expect(
        model
          .countDocuments({
            $expr: { $lt: ['$quantity_used', '$quantity'] },
          })
          .exec(),
      ).rejects.toThrow(/\$expr is not allowed/);
      const trusted = await model
        .countDocuments({
          $expr: mongoose.trusted({ $lt: ['$quantity_used', '$quantity'] }),
        })
        .exec();
      expect(trusted).toBe(1);
    });
  });
  describe('given every query operator the API uses (#6198)', () => {
    async function withOperatorProbe(
      options: ConnectOptions,
      run: (model: Model<unknown>) => Promise<void>,
    ): Promise<void> {
      const databaseName = `gogocash_sanitize_ops_${process.pid}_${Date.now()}_${Math.random()
        .toString(16)
        .slice(2)}`;
      const connection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, databaseName),
          options,
        )
        .asPromise();
      try {
        const model = connection.model<unknown>(
          'SanitizeOperatorProbe',
          new mongoose.Schema(PROBE_SCHEMA_DEFINITION),
        );
        await model.create(probeDocument());
        // A second document no row is written to select.
        await model.create({
          ...probeDocument(),
          status: 'rejected',
          amount: 7,
          tags: [],
        });
        await run(model);
      } finally {
        await connection.dropDatabase();
        await connection.close();
      }
    }

    async function idsOf(
      model: Model<unknown>,
      filter: Record<string, unknown>,
    ) {
      const rows = (await model
        .find(filter)
        .select({ _id: 1, status: 1 })
        .lean()
        .exec()) as Array<{
        status?: string;
      }>;
      return rows.map((row) => row.status).sort();
    }

    it('then each trusted filter selects the same documents as with sanitizeFilter off', async () => {
      const withoutOption: Record<string, Array<string | undefined>> = {};
      await withOperatorProbe({ sanitizeFilter: false }, async (model) => {
        for (const row of OPERATOR_ROWS)
          withoutOption[row.name] = await idsOf(model, row.filter());
      });
      await withOperatorProbe(
        { ...mongooseConnectionOptions },
        async (model) => {
          for (const row of OPERATOR_ROWS) {
            const selected = await idsOf(model, row.filter());
            expect({ row: row.name, selected }).toEqual({
              row: row.name,
              selected: withoutOption[row.name],
            });
            expect({ row: row.name, probe: selected.includes('ok') }).toEqual({
              row: row.name,
              probe: row.matchesProbe,
            });
          }
        },
      );
    });

    it('then each untrusted twin selects nothing or is refused', async () => {
      await withOperatorProbe(
        { ...mongooseConnectionOptions },
        async (model) => {
          for (const row of OPERATOR_ROWS) {
            if (row.untrustedIsUnchanged || !row.matchesProbe) continue;
            const outcome = await idsOf(
              model,
              withoutTrustedMarks(row.filter()),
            ).then(
              (selected) => ({ row: row.name, selected }),
              (error: Error) => ({
                row: row.name,
                refused: error.message.length > 0,
              }),
            );
            expect([
              { row: row.name, selected: [] },
              { row: row.name, refused: true },
            ]).toContainEqual(outcome);
          }
        },
      );
    });
  });
});
