import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoPolicyMediaCleanupAdapter } from './policy-media-cleanup.mongo.adapter';
import type { PolicyMediaCleanupJournalEntry } from './policy-media-cleanup.port';
import { describePolicyMediaCleanupPortContract } from './policy-media-cleanup.port.contract';
import {
  FakePolicyMediaCleanupStore,
  throwingCleanupModel,
} from './testing/fake-policy-media-cleanup-store';

/**
 * The port contract on the real adapter over the in-memory store, so CI
 * (which skips the replica-set spec) runs it too (#6462 Part 4).
 */
describe('MongoPolicyMediaCleanupAdapter on the fake store (#6462 Part 4)', () => {
  const store = new FakePolicyMediaCleanupStore();
  const adapter = () =>
    new MongoPolicyMediaCleanupAdapter(
      store.cleanupModel() as never,
      store.lifecycleCommandModel() as never,
      store.mediaWriteCommandModel() as never,
    );

  function rowsOf(
    collection: Array<Record<string, unknown>>,
  ): Array<Record<string, unknown>> {
    return [...collection]
      .sort((left, right) => String(left._id).localeCompare(String(right._id)))
      .map((row) => {
        const copy = { ...row };
        delete copy.createdAt;
        delete copy.updatedAt;
        delete copy.__v;
        return copy;
      });
  }

  const cleanupRows = () => rowsOf(store.cleanups);

  describePolicyMediaCleanupPortContract('fake', () => ({
    port: adapter,
    transactions: () =>
      new MongoTransactionAdapter(store.connection() as never),
    brokenPort: () =>
      new MongoPolicyMediaCleanupAdapter(
        throwingCleanupModel() as never,
        throwingCleanupModel() as never,
        throwingCleanupModel() as never,
      ),
    reset: async () => store.reset(),
    newId: () => new Types.ObjectId(),
    sameId: (left, right) =>
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right),
    storeCleanups: async (rows) => store.insert(store.cleanups, rows),
    storeLifecycleCommands: async (rows) =>
      store.insert(store.lifecycleCommands, rows),
    storeMediaWriteCommands: async (rows) =>
      store.insert(store.mediaWriteCommands, rows),
    cleanupRows: async () => cleanupRows(),
    lifecycleCommandRows: async () => rowsOf(store.lifecycleCommands),
    mediaWriteCommandRows: async () => rowsOf(store.mediaWriteCommands),
  }));

  const journal = (): PolicyMediaCleanupJournalEntry => ({
    owner_type: 'offer',
    owner_id: new Types.ObjectId(),
    request_key: 'offer-delete:bridge:v1',
    payload_hash: 'a'.repeat(64),
    attempt_token: 'offer-delete:bridge:v1',
    reason: 'content-delete',
    asset: {
      provider: 'legacy-unverified',
      ownership: 'legacy-unverified',
      url: 'https://legacy.example/bridge.png',
      object_key: 'legacy-reference/bridge',
      sha256: 'b'.repeat(64),
      original_name: 'legacy-reference-bridge',
    },
    reconciliation_required: false,
  });

  describe('the caller session bridge', () => {
    beforeEach(() => store.reset());

    it("commits with the caller's transaction", async () => {
      const session = store.startSession();
      await session.withTransaction(async () => {
        await adapter().journalOnceInSession(journal(), session as never);
      });
      expect(cleanupRows()).toHaveLength(1);
    });

    it("rolls back when the caller's transaction throws after it", async () => {
      const session = store.startSession();
      const failure = new Error('the caller failed after the journal');
      await expect(
        session.withTransaction(async () => {
          await adapter().journalOnceInSession(journal(), session as never);
          throw failure;
        }),
      ).rejects.toBe(failure);
      expect(cleanupRows()).toEqual([]);
    });

    it("hands the caller the store's own error, not DuplicateKeyError", async () => {
      const broken = new MongoPolicyMediaCleanupAdapter(
        throwingCleanupModel() as never,
        store.lifecycleCommandModel() as never,
        store.mediaWriteCommandModel() as never,
      );
      const caught = await broken
        .journalOnceInSession(journal(), store.startSession() as never)
        .catch((error: unknown) => error);
      expect(caught).not.toBeInstanceOf(DuplicateKeyError);
      expect((caught as { code?: unknown }).code).toBe(166);
    });

    it('with no session, writes at once and keeps the row if a transaction later throws', async () => {
      const session = store.startSession();
      await expect(
        session.withTransaction(async () => {
          await adapter().journalOnceInSession(journal(), undefined);
          throw new Error('a later step failed');
        }),
      ).rejects.toThrow('a later step failed');
      expect(cleanupRows()).toHaveLength(1);
    });
  });

  describe('the fake matches as MongoDB does', () => {
    beforeEach(() => store.reset());

    it('an ObjectId does not match the same hex as a string', async () => {
      const id = new Types.ObjectId();
      store.insert(store.cleanups, [{ _id: id, status: 'pending' }]);
      const model = store.cleanupModel() as {
        find(filter: Record<string, unknown>): PromiseLike<unknown[]>;
      };
      await expect(model.find({ _id: id.toHexString() })).resolves.toEqual([]);
      await expect(model.find({ _id: id })).resolves.toHaveLength(1);
    });

    it('a dotted path walks every planned asset, $elemMatch needs one', async () => {
      store.insert(store.mediaWriteCommands, [
        {
          _id: new Types.ObjectId(),
          planned_assets: [{ asset: { url: 'a' } }, { asset: { sha256: 'b' } }],
        },
      ]);
      const model = store.mediaWriteCommandModel() as {
        findOne(filter: Record<string, unknown>): PromiseLike<unknown>;
      };
      await expect(
        model.findOne({
          'planned_assets.asset.url': 'a',
          'planned_assets.asset.sha256': 'b',
        }),
      ).resolves.not.toBeNull();
      await expect(
        model.findOne({
          planned_assets: {
            $elemMatch: { 'asset.url': 'a', 'asset.sha256': 'b' },
          },
        }),
      ).resolves.toBeNull();
    });

    it('an operator it does not model throws instead of answering', async () => {
      store.insert(store.cleanups, [
        { _id: new Types.ObjectId(), attempts: 2 },
      ]);
      const model = store.cleanupModel() as {
        find(filter: Record<string, unknown>): PromiseLike<unknown[]>;
      };
      await expect(model.find({ attempts: { $gt: 1 } })).rejects.toThrow(
        'fake cleanup store: operator $gt',
      );
    });
  });
});
