import { ConflictException } from '@nestjs/common';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';

/**
 * The contract every `PolicyMediaAssetRegistryPort` adapter keeps (#6462
 * Part 3). The MongoDB adapter runs it now. No test names a store's error
 * class. A database failure carries a numeric code; "not implemented" does not.
 */
export interface PolicyMediaAssetRegistryContractHarness {
  service(): PolicyMediaAssetRegistryService;
  transactions(): TransactionPort;
  /** The registry collection itself fails. */
  registryDown(): PolicyMediaAssetRegistryService;
  /** The category reference count fails. The registry is healthy. */
  categoryDown(): PolicyMediaAssetRegistryService;
  /** The offer reference count fails. The registry is healthy. */
  offerDown(): PolicyMediaAssetRegistryService;
  /** The brand reference count fails. The registry is healthy. */
  brandDown(): PolicyMediaAssetRegistryService;
  reset(): Promise<void>;
  targetUrl(): string;
  decoyUrl(): string;
  asset(ownerKey?: string): CommandOwnedStoredMediaAsset;
  seedActiveAndDecoy(): Promise<void>;
  seedDecoy(): Promise<void>;
  /** Same url as the asset, a different owner, plus the decoy. */
  seedConflicting(): Promise<void>;
  /**
   * One document for every media field of Category, Offer and Brand, plus a
   * document each filter must not count. Returns the counts the port owes.
   */
  seedReferences(): Promise<{
    categories: number;
    offers: number;
    brands: number;
  }>;
  row(url: string): Promise<Record<string, unknown> | null>;
  /** The decoy registry row is the one seeded beside the target. */
  decoyUntouched(before: Record<string, unknown> | null): Promise<void>;
  referenceSnapshot(): Promise<string>;
  /** A store failure inside `tx`, after the registry write. */
  failInside(tx: TransactionToken): Promise<void>;
  /** The caller's session for `tx`, when the harness can open one. */
  sessionOf(tx: TransactionToken): unknown;
  /** Whether the store supports Mongoose ClientSession caller-session tests. */
  supportsCallerSessionTests?: boolean;
}

const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;

function storeCode(error: unknown): number | string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (
      'code' in current &&
      typeof (current as { code?: unknown }).code === 'number'
    ) {
      return (current as { code: number }).code;
    }
    if (
      'code' in current &&
      typeof (current as { code?: unknown }).code === 'string' &&
      PG_SQLSTATE_RE.test((current as { code: string }).code)
    ) {
      return (current as { code: string }).code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(storeCode(error)).toBeDefined();
    expect(error).not.toBeInstanceOf(DuplicateKeyError);
    return;
  }
  throw new Error('the store failure was swallowed');
}

export function describePolicyMediaAssetRegistryPortContract(
  name: string,
  harness: () => PolicyMediaAssetRegistryContractHarness,
): void {
  describe(`PolicyMediaAssetRegistryPort contract: ${name}`, () => {
    let h: PolicyMediaAssetRegistryContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('registers one plain active row and leaves the decoy untouched', async () => {
      await h.seedDecoy();
      const before = await h.row(h.decoyUrl());
      const row = await h
        .transactions()
        .run((tx) => h.service().registerCommandOwned(h.asset(), tx));
      expectPlainRow(row);
      expect(row).toMatchObject({
        url: h.targetUrl(),
        state: 'active',
        revision: 1,
        owner_key: 'owner-a',
      });
      expect(await h.row(h.targetUrl())).toMatchObject({
        state: 'active',
        revision: 1,
      });
      const rows = await h.row(h.targetUrl());
      expect(rows).not.toBeNull();
      await h.decoyUntouched(before);
    });

    it('a second register of the same identity bumps the revision only', async () => {
      await h.seedDecoy();
      const before = await h.row(h.decoyUrl());
      await h
        .transactions()
        .run((tx) => h.service().registerCommandOwned(h.asset(), tx));
      const again = await h
        .transactions()
        .run((tx) => h.service().registerCommandOwned(h.asset(), tx));
      expectPlainRow(again);
      expect(again.revision).toBe(2);
      expect(await h.row(h.targetUrl())).toMatchObject({ revision: 2 });
      await h.decoyUntouched(before);
    });

    it('a different identity for the same url throws DuplicateKeyError and leaves both rows', async () => {
      await h.seedConflicting();
      const before = await h.row(h.decoyUrl());
      let caught: unknown;
      try {
        await h
          .transactions()
          .run((tx) =>
            h.service().registerCommandOwned(h.asset('owner-b'), tx),
          );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DuplicateKeyError);
      expect((caught as { code?: unknown }).code).toBeUndefined();
      expect(await h.row(h.targetUrl())).toMatchObject({
        owner_key: 'owner-a',
        state: 'active',
        revision: 1,
      });
      await h.decoyUntouched(before);
    });

    it('swallowing DuplicateKeyError still rejects and commits nothing', async () => {
      await h.seedConflicting();
      const before = await h.row(h.decoyUrl());
      let poisoned: unknown;
      let settled: unknown;
      try {
        settled = await h.transactions().run(async (tx) => {
          try {
            await h.service().registerCommandOwned(h.asset('owner-b'), tx);
          } catch (error) {
            poisoned = error;
            await expect(
              h.service().touchAttach(h.targetUrl(), tx),
            ).rejects.toBe(error);
            return 'swallowed';
          }
          return 'registered';
        });
      } catch (error) {
        settled = error;
      }
      expect(settled).toBe(poisoned);
      expect(poisoned).toBeInstanceOf(DuplicateKeyError);
      expect(await h.row(h.targetUrl())).toMatchObject({
        owner_key: 'owner-a',
        revision: 1,
      });
      await h.decoyUntouched(before);
    });

    it('two concurrent registers of one new asset leave one row and the decoy', async () => {
      await h.seedDecoy();
      const before = await h.row(h.decoyUrl());
      const results = await Promise.allSettled([
        h
          .transactions()
          .run((tx) => h.service().registerCommandOwned(h.asset(), tx)),
        h
          .transactions()
          .run((tx) => h.service().registerCommandOwned(h.asset(), tx)),
      ]);
      const rejected = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      for (const failure of rejected) {
        expect(failure.reason).toBeInstanceOf(DuplicateKeyError);
      }
      expect(results.some((result) => result.status === 'fulfilled')).toBe(
        true,
      );
      expect(await h.row(h.targetUrl())).toMatchObject({
        url: h.targetUrl(),
        state: 'active',
      });
      await h.decoyUntouched(before);
    });

    it('two concurrent delete claims leave one deleting row and the decoy', async () => {
      await h.seedActiveAndDecoy();
      const before = await h.row(h.decoyUrl());
      const results = await Promise.all([
        h
          .transactions()
          .run((tx) => h.service().beginDelete(h.targetUrl(), tx)),
        h
          .transactions()
          .run((tx) => h.service().beginDelete(h.targetUrl(), tx)),
      ]);
      const wins = results.filter((result) => result.claimed);
      expect(wins).toHaveLength(1);
      expect(wins[0]).toMatchObject({ claimed: true });
      const loser = results.find((result) => !result.claimed);
      expect(loser).toMatchObject({ claimed: false, reason: 'busy' });
      const row = await h.row(h.targetUrl());
      expect(row).toMatchObject({ state: 'deleting', revision: 2 });
      if (wins[0] && wins[0].claimed) {
        expect(row).toMatchObject({ delete_token: wins[0].delete_token });
        expectPlainRow(wins[0].registry);
      }
      await h.decoyUntouched(before);
    });

    it('a concurrent register and delete leave one row and the decoy', async () => {
      await h.seedDecoy();
      const before = await h.row(h.decoyUrl());
      const results = await Promise.allSettled([
        h
          .transactions()
          .run((tx) => h.service().registerCommandOwned(h.asset(), tx)),
        h
          .transactions()
          .run((tx) => h.service().beginDelete(h.targetUrl(), tx)),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toBeInstanceOf(DuplicateKeyError);
        }
      }
      const row = await h.row(h.targetUrl());
      expect(row).toMatchObject({ url: h.targetUrl() });
      expect(['active', 'deleting']).toContain(row?.state);
      await h.decoyUntouched(before);
    });

    it('counts each model on its own fields and does not write those documents', async () => {
      const expected = await h.seedReferences();
      await h.seedActiveAndDecoy();
      const before = await h.referenceSnapshot();
      const decoy = await h.row(h.decoyUrl());
      const claim = await h
        .transactions()
        .run((tx) => h.service().beginDelete(h.targetUrl(), tx));
      expect(claim).toEqual({
        claimed: false,
        reason: 'referenced',
        references: {
          categories: expected.categories,
          offers: expected.offers,
          brands: expected.brands,
          total: expected.categories + expected.offers + expected.brands,
        },
      });
      expect(await h.row(h.targetUrl())).toMatchObject({
        state: 'active',
        revision: 1,
      });
      expect(await h.referenceSnapshot()).toBe(before);
      await h.decoyUntouched(decoy);
    });

    it('register, touch, finalize and fail leave the reference documents unchanged', async () => {
      const refs = await h.seedReferences();
      await h.seedDecoy();
      const beforeRefs = await h.referenceSnapshot();
      const beforeDecoy = await h.row(h.decoyUrl());
      await h
        .transactions()
        .run((tx) => h.service().registerCommandOwned(h.asset(), tx));
      expect(await h.referenceSnapshot()).toBe(beforeRefs);
      const touched = await h
        .transactions()
        .run((tx) => h.service().touchAttach(h.targetUrl(), tx));
      expect(touched).toMatchObject({ tracked: true });
      if (touched.tracked) expectPlainRow(touched.registry);
      expect(await h.referenceSnapshot()).toBe(beforeRefs);
      const blocked = await h
        .transactions()
        .run((tx) => h.service().beginDelete(h.targetUrl(), tx));
      expect(blocked).toMatchObject({
        claimed: false,
        reason: 'referenced',
        references: { categories: refs.categories },
      });
      expect(await h.referenceSnapshot()).toBe(beforeRefs);
      await h.decoyUntouched(beforeDecoy);
    });

    it('a register rolls back when a later step throws', async () => {
      await h.seedDecoy();
      const before = await h.row(h.decoyUrl());
      await expectStoreFailure(() =>
        h.transactions().run(async (tx) => {
          await h.service().registerCommandOwned(h.asset(), tx);
          await h.failInside(tx);
        }),
      );
      expect(await h.row(h.targetUrl())).toBeNull();
      await h.decoyUntouched(before);
    });

    it('a touch rolls back when a later step throws', async () => {
      await h.seedActiveAndDecoy();
      const before = await h.row(h.decoyUrl());
      await expectStoreFailure(() =>
        h.transactions().run(async (tx) => {
          await h.service().touchAttach(h.targetUrl(), tx);
          await h.failInside(tx);
        }),
      );
      expect(await h.row(h.targetUrl())).toMatchObject({ revision: 1 });
      await h.decoyUntouched(before);
    });

    it('a broken registry throws from register, touch, delete, finalize and fail', async () => {
      await h.seedActiveAndDecoy();
      const down = h.registryDown();
      await expectStoreFailure(() =>
        h.transactions().run((tx) => down.registerCommandOwned(h.asset(), tx)),
      );
      await expectStoreFailure(() =>
        h.transactions().run((tx) => down.touchAttach(h.targetUrl(), tx)),
      );
      await expectStoreFailure(() =>
        h.transactions().run((tx) => down.beginDelete(h.targetUrl(), tx)),
      );
      await expectStoreFailure(() =>
        h
          .transactions()
          .run((tx) => down.finalizeDeleted(h.targetUrl(), 'worker-a', tx)),
      );
      await expectStoreFailure(() =>
        h
          .transactions()
          .run((tx) =>
            down.failDelete(h.targetUrl(), 'worker-a', new Error('r2'), tx),
          ),
      );
      expect(await h.row(h.targetUrl())).toMatchObject({ state: 'active' });
    });

    it('a category count failure throws and does not claim the row', async () => {
      await h.seedActiveAndDecoy();
      const before = await h.row(h.decoyUrl());
      await expectStoreFailure(() =>
        h
          .transactions()
          .run((tx) => h.categoryDown().beginDelete(h.targetUrl(), tx)),
      );
      expect(await h.row(h.targetUrl())).toMatchObject({
        state: 'active',
        revision: 1,
      });
      await h.decoyUntouched(before);
    });

    it('an offer count failure throws and does not claim the row', async () => {
      await h.seedActiveAndDecoy();
      await expectStoreFailure(() =>
        h
          .transactions()
          .run((tx) => h.offerDown().beginDelete(h.targetUrl(), tx)),
      );
      expect(await h.row(h.targetUrl())).toMatchObject({
        state: 'active',
        revision: 1,
      });
    });

    it('a brand count failure throws and does not claim the row', async () => {
      await h.seedActiveAndDecoy();
      await expectStoreFailure(() =>
        h
          .transactions()
          .run((tx) => h.brandDown().beginDelete(h.targetUrl(), tx)),
      );
      expect(await h.row(h.targetUrl())).toMatchObject({
        state: 'active',
        revision: 1,
      });
    });

    it('a caller session duplicate is the registry conflict, not DuplicateKeyError', async () => {
      if (h.supportsCallerSessionTests === false) return;
      await h.seedConflicting();
      const before = await h.row(h.decoyUrl());
      let caught: unknown;
      try {
        await h
          .transactions()
          .run((tx) =>
            h
              .service()
              .registerCommandOwnedInSession(
                h.asset('owner-b'),
                h.sessionOf(tx) as never,
              ),
          );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConflictException);
      expect(caught).not.toBeInstanceOf(DuplicateKeyError);
      expect(await h.row(h.targetUrl())).toMatchObject({
        owner_key: 'owner-a',
      });
      await h.decoyUntouched(before);
    });
  });
}
