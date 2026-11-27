import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { PolicyRow, PolicyWrite } from './policy.port';
import { PolicyService } from './policy.service';
import { FakePolicyStore } from './testing/fake-policy-store';

/**
 * #6462 Part 11. `PolicyService` on `PolicyPort`: which method it calls, in
 * what order, with which id, write and token; that nothing follows a refusal
 * or a store failure; and, on the in-memory store, that the token reaches
 * every read and the write of an upsert, so they run in the caller's
 * transaction (the category revision fence's run).
 */

const CATEGORY_ID = '646211000000000000000001';
const ROW: PolicyRow = {
  _id: '646211000000000000000101',
  category_id: CATEGORY_ID,
};
const TERMS = { primary_locale: 'en', translations: { en: 'Terms', ja: '' } };
const NORMALISED_TERMS = {
  primary_locale: 'en',
  translations: { en: 'Terms' },
  content_source: undefined,
  template_id: undefined,
  additional_terms: undefined,
};
const BANNER = { primary_locale: 'th', translations: { th: 'Banner' } };

function makeStub(
  answers: { active?: boolean; exists?: boolean; failing?: string } = {},
) {
  const calls: Array<[string, ...unknown[]]> = [];
  const storeError = Object.assign(new Error('store down'), { code: 6 });
  const answer = async <T>(name: string, args: unknown[], value: T) => {
    calls.push([name, ...args]);
    if (answers.failing === name) throw storeError;
    return value;
  };
  const port = {
    activeCategoryExists: (categoryId: string, tx: TransactionToken | null) =>
      answer('activeCategoryExists', [categoryId, tx], answers.active ?? true),
    categoryPolicy: (categoryId: string) =>
      answer('categoryPolicy', [categoryId], ROW),
    activeCategoryPolicies: () => answer('activeCategoryPolicies', [], [ROW]),
    policyExists: (categoryId: string, tx: TransactionToken | null) =>
      answer('policyExists', [categoryId, tx], answers.exists ?? false),
    writePolicy: (
      categoryId: string,
      write: PolicyWrite,
      tx: TransactionToken | null,
    ) => answer('writePolicy', [categoryId, write, tx], ROW),
    deletePolicy: (categoryId: string) =>
      answer('deletePolicy', [categoryId], true),
  };
  return { service: new PolicyService(port), calls, storeError };
}

const TOKEN: TransactionToken = { kind: 'transaction-token' };

describe('PolicyService on PolicyPort (#6462 Part 11)', () => {
  describe('findByCategory', () => {
    it('reads the category outside any transaction, then its policy', async () => {
      const { service, calls } = makeStub();
      await expect(service.findByCategory(CATEGORY_ID)).resolves.toBe(ROW);
      expect(calls).toEqual([
        ['activeCategoryExists', CATEGORY_ID, null],
        ['categoryPolicy', CATEGORY_ID],
      ]);
    });

    it('reads no policy for a category that is not active', async () => {
      const { service, calls } = makeStub({ active: false });
      await expect(service.findByCategory(CATEGORY_ID)).resolves.toBeNull();
      expect(calls).toEqual([['activeCategoryExists', CATEGORY_ID, null]]);
    });

    it('calls no port method for an invalid id', async () => {
      const { service, calls } = makeStub();
      await expect(service.findByCategory('nope')).rejects.toMatchObject({
        status: 400,
      });
      expect(calls).toEqual([]);
    });

    it("rejects with the store's own failure and reads nothing after it", async () => {
      const { service, calls, storeError } = makeStub({
        failing: 'activeCategoryExists',
      });
      await expect(service.findByCategory(CATEGORY_ID)).rejects.toBe(
        storeError,
      );
      expect(calls).toHaveLength(1);
    });
  });

  describe('list', () => {
    it("answers the port's rows as they are", async () => {
      const { service, calls } = makeStub();
      await expect(service.list()).resolves.toEqual([ROW]);
      expect(calls).toEqual([['activeCategoryPolicies']]);
    });
  });

  describe('upsert', () => {
    it('passes the one token to both reads and the write, in that order', async () => {
      const { service, calls } = makeStub();
      await expect(
        service.upsert({ category_id: CATEGORY_ID, terms: TERMS }, TOKEN),
      ).resolves.toBe(ROW);
      expect(calls).toEqual([
        ['activeCategoryExists', CATEGORY_ID, TOKEN],
        ['policyExists', CATEGORY_ID, TOKEN],
        [
          'writePolicy',
          CATEGORY_ID,
          { insert: true, terms: NORMALISED_TERMS },
          TOKEN,
        ],
      ]);
      expect(calls[2][2]).toStrictEqual({
        insert: true,
        terms: NORMALISED_TERMS,
      });
    });

    it('passes null to both reads and the write before activation', async () => {
      const { service, calls } = makeStub();
      await service.upsert({ category_id: CATEGORY_ID, terms: TERMS }, null);
      expect(calls.map((call) => call[call.length - 1])).toEqual([
        null,
        null,
        null,
      ]);
    });

    it('updates (insert false) when the category has a policy, with only the blocks the request names', async () => {
      const { service, calls } = makeStub({ exists: true });
      await service.upsert(
        { category_id: CATEGORY_ID, banner: BANNER, clear_terms: true },
        TOKEN,
      );
      expect(calls[2][2]).toStrictEqual({
        insert: false,
        banner: {
          ...BANNER,
          content_source: undefined,
          template_id: undefined,
          additional_terms: undefined,
        },
        clearTerms: true,
      });

      const clears = makeStub({ exists: true });
      await clears.service.upsert(
        { category_id: CATEGORY_ID, clear_banner: true, clear_terms: true },
        null,
      );
      expect(clears.calls[2][2]).toStrictEqual({
        insert: false,
        clearBanner: true,
        clearTerms: true,
      });
    });

    it('stops after the refusal: no policy read for a missing category or a conflicting request, no write after a refused body', async () => {
      const missing = makeStub({ active: false });
      await expect(
        missing.service.upsert(
          { category_id: CATEGORY_ID, terms: TERMS },
          TOKEN,
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(missing.calls.map(([name]) => name)).toEqual([
        'activeCategoryExists',
      ]);

      const conflicting = makeStub();
      await expect(
        conflicting.service.upsert(
          { category_id: CATEGORY_ID, terms: TERMS, clear_terms: true },
          TOKEN,
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(conflicting.calls.map(([name]) => name)).toEqual([
        'activeCategoryExists',
      ]);

      for (const dto of [
        { category_id: CATEGORY_ID, banner: BANNER },
        {
          category_id: CATEGORY_ID,
          terms: { primary_locale: 'en', translations: { xx: 'no' } },
        },
      ]) {
        const refused = makeStub();
        await expect(refused.service.upsert(dto, TOKEN)).rejects.toMatchObject({
          status: 400,
        });
        expect(refused.calls.map(([name]) => name)).toEqual([
          'activeCategoryExists',
          'policyExists',
        ]);
      }
    });

    it("rejects with the store's own failure of each call, and calls nothing after it", async () => {
      for (const [failing, made] of [
        ['activeCategoryExists', 1],
        ['policyExists', 2],
        ['writePolicy', 3],
      ] as const) {
        const { service, calls, storeError } = makeStub({ failing });
        await expect(
          service.upsert({ category_id: CATEGORY_ID, terms: TERMS }, TOKEN),
        ).rejects.toBe(storeError);
        expect(calls).toHaveLength(made);
      }
    });
  });

  describe('remove', () => {
    it("answers whether the port deleted a row, and rejects with the store's own failure", async () => {
      const { service, calls } = makeStub();
      await expect(service.remove(CATEGORY_ID)).resolves.toEqual({
        deleted: true,
      });
      expect(calls).toEqual([['deletePolicy', CATEGORY_ID]]);

      const failing = makeStub({ failing: 'deletePolicy' });
      await expect(failing.service.remove(CATEGORY_ID)).rejects.toBe(
        failing.storeError,
      );
    });
  });

  describe("in the caller's transaction, on the in-memory store", () => {
    const NOW = new Date('2026-11-21T00:00:00.000Z');

    function makeStore(policy: boolean) {
      const store = new FakePolicyStore(() => NOW);
      store.storeCategories([
        {
          _id: new Types.ObjectId(CATEGORY_ID),
          name: 'Shopping',
          lifecycle_status: 'active',
        },
      ]);
      if (policy) {
        store.storePolicies([
          {
            _id: new Types.ObjectId(),
            category_id: new Types.ObjectId(CATEGORY_ID),
            terms: TERMS,
          },
        ]);
      }
      return { store, service: new PolicyService(store) };
    }

    it("a second upsert in the run sees the first one's row through the token", async () => {
      const { store, service } = makeStore(false);

      await store.transactions().run(async (tx) => {
        await service.upsert({ category_id: CATEGORY_ID, terms: TERMS }, tx);
        // A banner-only write needs the policy the first upsert inserted.
        return service.upsert({ category_id: CATEGORY_ID, banner: BANNER }, tx);
      });

      expect(store.policies).toEqual([
        expect.objectContaining({ banner: BANNER }),
      ]);
    });

    it('a category stored earlier in the run is active for the upsert', async () => {
      const { store, service } = makeStore(false);
      const categoryId = '646211000000000000000002';

      await store.transactions().run(async (tx) => {
        store.storeCategories(
          [{ _id: new Types.ObjectId(categoryId), name: 'Food' }],
          tx,
        );
        return service.upsert({ category_id: categoryId, terms: TERMS }, tx);
      });

      expect(store.policies.map((row) => String(row.category_id))).toEqual([
        categoryId,
      ]);
    });

    it('a run that throws after the upsert leaves the stored policies as they were', async () => {
      for (const policy of [false, true]) {
        const { store, service } = makeStore(policy);
        const before = JSON.stringify(store.policies);

        await expect(
          store.transactions().run(async (tx) => {
            await service.upsert(
              { category_id: CATEGORY_ID, terms: TERMS, banner: BANNER },
              tx,
            );
            throw new Error('the fence fails after the writer');
          }),
        ).rejects.toThrow('the fence fails after the writer');
        expect(JSON.stringify(store.policies)).toBe(before);
      }
    });
  });
});
