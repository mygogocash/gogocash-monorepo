import { Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import { isMaxTimeMSExpired } from 'src/test-support/mongo-port-contract';

import { describeAdminMoneyOperationsReadsContract } from './admin-money-operations-reads.port.contract';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';
import {
  describeAdminMoneyOperationsPortContract,
  type SeedRow,
  type StoredRow,
} from './admin-money-operations.port.contract';
import { describeAdminMoneyOperationsConversionReadsSwitch } from './testing/admin-money-operations-conversion-reads-switch.scenarios';
import { describeAdminMoneyOperationsJournalSwitch } from './testing/admin-money-operations-journal-switch.scenarios';
import { FakeAdminMoneyOperationsStore } from './testing/fake-admin-money-operations-models';

/**
 * #6405 Part 3: the money-operation journal port's contract in CI. The REAL
 * MongoDB adapter runs over in-memory stand-ins for its two models, so the
 * adapter's own calls are part of the CI gate;
 * `admin-money-operations.port.contract.mongo.spec.ts` runs the same contract
 * on a real replica set.
 */
const store = FakeAdminMoneyOperationsStore.working();
const broken = FakeAdminMoneyOperationsStore.broken();

const adapterOn = (
  on: FakeAdminMoneyOperationsStore,
  claimModel: unknown = on.claimModel,
) =>
  new MongoAdminMoneyOperationsAdapter(
    on.operationModel as never,
    on.previewModel as never,
    on.conversionModel as never,
    claimModel as never,
  );

const MONGOOSE_FIELDS = new Set(['createdAt', 'updatedAt', '__v']);

/** `id` becomes an ObjectId `_id`. */
const asStored = ({ id, ...fields }: SeedRow) => ({
  _id: new Types.ObjectId(id),
  ...fields,
});

/** Each ObjectId as hex, no Mongoose fields, in `_id` order. */
const asHex = (rows: Record<string, unknown>[]): StoredRow[] =>
  rows
    .map(
      (row) =>
        Object.fromEntries(
          Object.entries(row)
            .filter(([key]) => !MONGOOSE_FIELDS.has(key))
            .map(([key, value]) => [
              key,
              value instanceof Types.ObjectId ? value.toHexString() : value,
            ]),
        ) as StoredRow,
    )
    .sort((a, b) => a._id.localeCompare(b._id));

const harness = () => ({
  port: () => adapterOn(store),
  brokenPort: () => adapterOn(broken),
  reset: () => store.reset(),
  seedRuns: async (rows) => store.operationModel.seed(rows.map(asStored)),
  seedPreviews: async (rows) => store.previewModel.seed(rows.map(asStored)),
  storedRuns: async () => asHex(store.operationModel.rows()),
  storedPreviews: async () => asHex(store.previewModel.rows()),
  dropIndexes: async () => {
    store.operationModel.dropIndexes();
    store.previewModel.dropIndexes();
  },
  indexes: async () => ({
    runs: store.operationModel.indexShapes(),
    previews: store.previewModel.indexShapes(),
  }),
  isStoreDuplicate: isMongoDuplicateKey,
});

describeAdminMoneyOperationsPortContract('in-memory models', harness);

// #6405 Part 4a: the service's own journal and preview calls, on the same store.
describeAdminMoneyOperationsJournalSwitch('in-memory models', harness);

// #6405 Part 4b: the conversion and missing-order claim reads.
const readsHarness = () => ({
  port: () => adapterOn(store),
  brokenPort: () => adapterOn(broken),
  reset: () => store.reset(),
  seedConversions: async (rows: readonly SeedRow[]) =>
    store.conversionModel.seed(rows.map(asStored)),
  seedClaims: async (rows: readonly SeedRow[]) =>
    store.claimModel.seed(rows.map(asStored)),
  slowClaimsPort: async (msPerRow: number) =>
    adapterOn(store, store.claimModel.slowed(msPerRow)),
  isTimeLimit: isMaxTimeMSExpired,
});

describeAdminMoneyOperationsReadsContract('in-memory models', readsHarness);
describeAdminMoneyOperationsConversionReadsSwitch(
  'in-memory models',
  readsHarness,
);

/**
 * Outside a run, a write keeps the store's own error: the port rejects with
 * the very object the store threw. The shared contract cannot tell a wrapper
 * that copies `code` from the original, so each write meets a model stub that
 * rejects with one sentinel.
 */
describe('MongoAdminMoneyOperationsAdapter: the store error is kept', () => {
  const duplicate = Object.assign(new Error('sentinel duplicate'), {
    code: 11000,
  });
  const other = Object.assign(new Error('sentinel failure'), {
    code: 'other',
  });
  const rejecting = (sentinel: Error) => ({
    create: () => Promise.reject(sentinel),
  });
  const run = {
    idempotency_key: 'k1',
    operation: 'held_conversion.release' as const,
    lock_key: 'held:7',
    actor_id: 'admin-1',
    actor_label: 'Admin One',
    reason: 'Checked the partner report.',
    params_key: '{}',
    preview_token: 'tok-1',
    started_at: new Date('2026-11-20T03:00:00.000Z'),
  };

  it('startRun answers duplicate for the duplicate code, as main does', async () => {
    const adapter = new MongoAdminMoneyOperationsAdapter(
      rejecting(duplicate) as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(adapter.startRun(run)).resolves.toBe('duplicate');
  });

  it('startRun rejects with the same object for a failure that is not a duplicate', async () => {
    const adapter = new MongoAdminMoneyOperationsAdapter(
      rejecting(other) as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(adapter.startRun(run)).rejects.toBe(other);
  });

  it('startRun rejects with the same object for code 11001, which main does not read as a duplicate', async () => {
    const legacy = Object.assign(new Error('sentinel legacy duplicate'), {
      code: 11001,
    });
    const adapter = new MongoAdminMoneyOperationsAdapter(
      rejecting(legacy) as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(adapter.startRun(run)).rejects.toBe(legacy);
  });

  it('insertPreview rejects with the same duplicate error object', async () => {
    const adapter = new MongoAdminMoneyOperationsAdapter(
      {} as never,
      rejecting(duplicate) as never,
      {} as never,
      {} as never,
    );
    await expect(
      adapter.insertPreview({
        token: 'tok-1',
        kind: 'held_conversion',
        actor_id: 'admin-1',
        params_key: '{}',
        state_hash: 'h',
        summary: {},
        expires_at: new Date('2026-11-20T03:15:00.000Z'),
      }),
    ).rejects.toBe(duplicate);
  });
});
