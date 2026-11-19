import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { CategoryIntegrityPort } from './category-integrity.port';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CategoryIntegrityService,
} from './category-integrity.service';

/**
 * #6462 Part 8. `CategoryIntegrityService` on stand-ins for its port, its
 * caller session and the transaction port, so CI (which skips the replica-set
 * specs) sees the moved branches: the latch, the reference-count reads with
 * and without the caller's session, the legacy create's duplicate, the run
 * boundary that gives a session-era caller the store's own duplicate back,
 * and the order inside each run.
 */

const CATEGORY_ID = new Types.ObjectId('646280000000000000070011');

function makeHarness(
  options: { attempts?: number; latch?: Record<string, unknown> } = {},
) {
  const order: string[] = [];
  const tokens: TransactionToken[] = [];
  const transactions = {
    // Runs `fn` `attempts` times, as a store that retries a transient error
    // would, and answers the last attempt's value.
    run: jest.fn(async (fn: (tx: TransactionToken) => Promise<unknown>) => {
      let value: unknown;
      for (let attempt = 1; attempt <= (options.attempts ?? 1); attempt += 1) {
        const tx = { kind: 'transaction-token' } as TransactionToken;
        tokens.push(tx);
        order.push(`run ${attempt}`);
        value = await fn(tx);
      }
      order.push('run settled');
      return value;
    }),
  };
  const port = {
    activationLatch: jest.fn().mockResolvedValue(options.latch ?? null),
    categoryNames: jest.fn().mockResolvedValue(null),
    aliasKeys: jest.fn().mockResolvedValue([]),
    offerIdsByPolicyCategory: jest.fn().mockResolvedValue([]),
    offerIdsByNormalizedCategory: jest.fn().mockResolvedValue([]),
    createLegacyCategory: jest.fn(),
    categoryByNormalizedName: jest.fn().mockResolvedValue(null),
    aliasByKey: jest.fn().mockResolvedValue(null),
    insertCategory: jest.fn(
      async (row: Record<string, unknown>, _tx?: TransactionToken) => ({
        ...row,
      }),
    ),
    reserveLegacyAlias: jest.fn().mockResolvedValue(undefined),
    activeCategory: jest.fn().mockResolvedValue({
      _id: CATEGORY_ID,
      name: 'Travel Deals',
      name_normalized: 'travel deals',
      lifecycle_status: 'active',
      revision: 3,
      image: 'https://media.example/old-icon.png',
    }),
    otherCategoryByNormalizedName: jest.fn().mockResolvedValue(null),
    tombstonedAlias: jest.fn().mockResolvedValue(null),
    inactiveAlias: jest.fn().mockResolvedValue(null),
    aliasOfAnotherCategory: jest.fn().mockResolvedValue(null),
    updateCategoryMetadata: jest.fn(
      async (
        _id: unknown,
        revision: unknown,
        _change?: unknown,
        _tx?: TransactionToken,
      ) => ({
        _id: CATEGORY_ID,
        revision: Number(revision) + 1,
      }),
    ),
  };
  for (const [name, method] of Object.entries(port)) {
    const original = method.getMockImplementation();
    method.mockImplementation(async (...args: unknown[]) => {
      order.push(name);
      return original ? original(...args) : undefined;
    });
  }
  const callerSessions = {
    categoryNamesInSession: jest.fn().mockResolvedValue(null),
    aliasKeysInSession: jest.fn().mockResolvedValue([]),
    offerIdsByPolicyCategoryInSession: jest.fn().mockResolvedValue([]),
    offerIdsByNormalizedCategoryInSession: jest.fn().mockResolvedValue([]),
  };
  const fence = {
    assertReady: jest.fn().mockResolvedValue(undefined),
    fenceReady: jest.fn(async () => {
      order.push('fenceReady');
    }),
  };
  const mediaRegistry = {
    touchAttach: jest.fn(async () => {
      order.push('touchAttach');
      return { tracked: false };
    }),
    touchAttachInSession: jest.fn(),
  };
  const mediaCleanup = {
    journalLegacyReplacements: jest.fn(async () => {
      order.push('journalLegacyReplacements');
      return [{ _id: 'journal' }];
    }),
    processRequest: jest.fn(async () => {
      order.push('processRequest');
      return { deleted: 0, pending: 0 };
    }),
  };
  const service = new CategoryIntegrityService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    mediaCleanup as never,
    mediaRegistry as never,
    fence as never,
    port as unknown as CategoryIntegrityPort,
    callerSessions as never,
    transactions as never,
  );
  return {
    service,
    port,
    callerSessions,
    fence,
    mediaRegistry,
    mediaCleanup,
    transactions,
    order,
    tokens,
  };
}

const READY_LATCH = {
  _id: 'latch',
  key: 'category-integrity',
  status: 'ready',
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
};

describe('CategoryIntegrityService on its ports (#6462 Part 8)', () => {
  describe('withNormalWrite', () => {
    it('takes the legacy branch with no latch, and the enforced one after a forced readiness check', async () => {
      const h = makeHarness();
      const branches = {
        legacy: jest.fn().mockResolvedValue('legacy'),
        enforced: jest.fn().mockResolvedValue('enforced'),
      };

      await expect(h.service.withNormalWrite(branches)).resolves.toBe('legacy');
      expect(h.fence.assertReady).not.toHaveBeenCalled();

      h.port.activationLatch.mockResolvedValueOnce(READY_LATCH);
      await expect(h.service.withNormalWrite(branches)).resolves.toBe(
        'enforced',
      );
      expect(h.fence.assertReady).toHaveBeenCalledWith(true);
      expect(h.port.activationLatch).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['not ready', { status: 'applying' }],
      [
        'at another version',
        { migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION - 1 },
      ],
    ])(
      'a latch %s blocks both branches with the 503',
      async (_name, fields) => {
        const h = makeHarness();
        h.port.activationLatch.mockResolvedValueOnce({
          ...READY_LATCH,
          ...fields,
        });
        const branches = { legacy: jest.fn(), enforced: jest.fn() };

        await expect(h.service.withNormalWrite(branches)).rejects.toMatchObject(
          {
            status: 503,
          },
        );
        expect(branches.legacy).not.toHaveBeenCalled();
        expect(branches.enforced).not.toHaveBeenCalled();
      },
    );
  });

  describe('referenceCounts', () => {
    it('reads through the port with no session, and through the caller session with one', async () => {
      const h = makeHarness();
      h.port.categoryNames.mockResolvedValueOnce({ name: 'Travel Deals' });
      h.port.aliasKeys.mockResolvedValueOnce(['Trips  Abroad', 'travel deals']);
      h.port.offerIdsByPolicyCategory.mockResolvedValueOnce(['a', 'b']);
      h.port.offerIdsByNormalizedCategory.mockResolvedValueOnce(['b', 'c']);

      await expect(h.service.referenceCounts(CATEGORY_ID)).resolves.toEqual({
        offer_policy_category_id: 2,
        offer_categories_normalized: 2,
        unique_offers: 3,
      });
      expect(h.port.categoryNames).toHaveBeenCalledWith(CATEGORY_ID);
      expect(h.port.offerIdsByPolicyCategory).toHaveBeenCalledWith(
        CATEGORY_ID.toHexString(),
      );
      expect(h.port.offerIdsByNormalizedCategory).toHaveBeenCalledWith([
        'travel deals',
        'trips abroad',
      ]);

      const session = { id: 'caller session' };
      h.callerSessions.categoryNamesInSession.mockResolvedValueOnce({
        name_normalized: 'travel deals',
      });
      await h.service.referenceCounts(CATEGORY_ID, session as never);
      expect(h.callerSessions.categoryNamesInSession).toHaveBeenCalledWith(
        CATEGORY_ID,
        session,
      );
      expect(h.callerSessions.aliasKeysInSession).toHaveBeenCalledWith(
        CATEGORY_ID,
        session,
      );
      expect(
        h.callerSessions.offerIdsByPolicyCategoryInSession,
      ).toHaveBeenCalledWith(CATEGORY_ID.toHexString(), session);
      expect(
        h.callerSessions.offerIdsByNormalizedCategoryInSession,
      ).toHaveBeenCalledWith(['travel deals'], session);
      expect(h.port.categoryNames).toHaveBeenCalledTimes(1);
    });

    it('sends the missing-identity value when no key is left, and skips the names read for a given name', async () => {
      const h = makeHarness();

      await h.service.referenceCounts(CATEGORY_ID);
      expect(h.port.offerIdsByNormalizedCategory).toHaveBeenLastCalledWith([
        '__missing-category-identity__',
      ]);

      await h.service.referenceCounts(CATEGORY_ID, undefined, 'old name');
      expect(h.port.categoryNames).toHaveBeenCalledTimes(1);
      expect(h.port.offerIdsByNormalizedCategory).toHaveBeenLastCalledWith([
        'old name',
      ]);
    });
  });

  describe('createLegacyCategory', () => {
    it("answers the legacy create's row, and its duplicate with today's 400", async () => {
      const h = makeHarness();
      h.port.createLegacyCategory.mockResolvedValueOnce({
        outcome: 'created',
        category: { _id: CATEGORY_ID, name: 'Travel Deals' },
      });

      await expect(
        h.service.createLegacyCategory(' Travel Deals '),
      ).resolves.toEqual({ _id: CATEGORY_ID, name: 'Travel Deals' });
      expect(h.port.createLegacyCategory).toHaveBeenCalledWith('Travel Deals');
      expect(h.transactions.run).not.toHaveBeenCalled();

      h.port.createLegacyCategory.mockResolvedValueOnce({
        outcome: 'duplicate',
      });
      const refused = await h.service
        .createLegacyCategory('Travel Deals')
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(BadRequestException);
      expect((refused as Error).message).toBe(
        'A category named "Travel Deals" already exists.',
      );
    });

    it('the enforced create fences, reads, inserts and reserves inside one run, and answers the inserted row', async () => {
      const h = makeHarness({ latch: READY_LATCH });

      const created = await h.service.createLegacyCategory('  Fresh   Finds ');

      expect(h.order).toEqual([
        'activationLatch',
        'run 1',
        'fenceReady',
        'categoryByNormalizedName',
        'aliasByKey',
        'insertCategory',
        'reserveLegacyAlias',
        'run settled',
      ]);
      expect(h.fence.fenceReady).toHaveBeenCalledWith(h.tokens[0]);
      const [row, insertTx] = h.port.insertCategory.mock.calls[0];
      expect(insertTx).toBe(h.tokens[0]);
      expect(Object.keys(row)).toEqual([
        '_id',
        'name',
        'name_normalized',
        'lifecycle_status',
        'revision',
      ]);
      expect(row).toMatchObject({
        name: 'Fresh Finds',
        name_normalized: 'fresh finds',
        lifecycle_status: 'active',
        revision: 1,
      });
      const [reservation, reserveTx] = h.port.reserveLegacyAlias.mock.calls[0];
      expect(reserveTx).toBe(h.tokens[0]);
      expect(reservation.category_id).toBe(row._id);
      expect(reservation.source_key).toBe('fresh finds');
      expect(reservation.request_key).toMatch(
        /^legacy-category:[0-9a-f-]{36}$/,
      );
      expect(created).toEqual(row);
    });

    it("a run the store retries makes a fresh id and key each attempt, and answers the last attempt's row", async () => {
      const h = makeHarness({ attempts: 2, latch: READY_LATCH });

      const created = await h.service.createLegacyCategory('Fresh Finds');

      const [[first], [second]] = h.port.insertCategory.mock.calls;
      expect(String(first._id)).not.toBe(String(second._id));
      expect(h.port.reserveLegacyAlias.mock.calls[0][0].request_key).not.toBe(
        h.port.reserveLegacyAlias.mock.calls[1][0].request_key,
      );
      expect(created).toEqual(second);
    });

    it.each([
      ['a category that holds the normalized name', 'categoryByNormalizedName'],
      ['an alias of the normalized name', 'aliasByKey'],
    ] as const)(
      '%s alone answers 409 inside the run, before any write',
      async (_name, guard) => {
        const h = makeHarness({ latch: READY_LATCH });
        h.port[guard].mockResolvedValueOnce({ _id: 'held' });

        await expect(
          h.service.createLegacyCategory('Fresh Finds'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(h.port.insertCategory).not.toHaveBeenCalled();
        expect(h.port.reserveLegacyAlias).not.toHaveBeenCalled();
      },
    );
  });

  describe("the run boundary gives a session-era caller the store's own duplicate", () => {
    const storeDuplicate = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
    });

    it.each([
      ['the enforced create', 'insertCategory'],
      ['the metadata update', 'updateCategoryMetadata'],
    ] as const)(
      '%s: a duplicate that ended the run leaves as the store threw it',
      async (_name, method) => {
        const h = makeHarness({ latch: READY_LATCH });
        h.port[method].mockRejectedValueOnce(
          new DuplicateKeyError(undefined, { cause: storeDuplicate }),
        );

        const caught = await (
          method === 'insertCategory'
            ? h.service.createLegacyCategory('Fresh Finds')
            : h.service.updateLegacyCategoryMetadata(String(CATEGORY_ID), {
                name: 'Trips',
              })
        ).catch((error: unknown) => error);

        expect(caught).toBe(storeDuplicate);
      },
    );

    it('a registry duplicate from the token touch also leaves as the store threw it', async () => {
      const h = makeHarness();
      h.mediaRegistry.touchAttach.mockRejectedValueOnce(
        new DuplicateKeyError(undefined, { cause: storeDuplicate }),
      );

      await expect(
        h.service.updateLegacyCategoryMetadata(String(CATEGORY_ID), {
          image: 'https://media.example/new-icon.png',
        }),
      ).rejects.toBe(storeDuplicate);
    });

    it('only a duplicate is given back as its cause: another error that carries a cause, or a duplicate without one, leaves whole', async () => {
      const withCause = Object.assign(new Error('the run failed'), {
        cause: storeDuplicate,
      });
      const bare = new DuplicateKeyError();
      for (const failure of [withCause, bare]) {
        const h = makeHarness({ latch: READY_LATCH });
        h.port.insertCategory.mockRejectedValueOnce(failure);
        await expect(
          h.service.createLegacyCategory('Fresh Finds'),
        ).rejects.toBe(failure);
      }
    });
  });

  describe('updateLegacyCategoryMetadata', () => {
    it('fences, reads, touches with the token, updates at the read revision, journals and reserves inside one run, then cleans up after it', async () => {
      const h = makeHarness();

      await h.service.updateLegacyCategoryMetadata(String(CATEGORY_ID), {
        name: 'Trips',
        image: 'https://media.example/new-icon.png',
      });

      expect(h.order).toEqual([
        'run 1',
        'fenceReady',
        'activeCategory',
        'otherCategoryByNormalizedName',
        'tombstonedAlias',
        'inactiveAlias',
        'aliasOfAnotherCategory',
        'touchAttach',
        'updateCategoryMetadata',
        'journalLegacyReplacements',
        'reserveLegacyAlias',
        'run settled',
        'processRequest',
      ]);
      const tx = h.tokens[0];
      expect(h.mediaRegistry.touchAttach).toHaveBeenCalledWith(
        'https://media.example/new-icon.png',
        tx,
      );
      expect(h.mediaRegistry.touchAttachInSession).not.toHaveBeenCalled();
      const [id, revision, change, updateTx] =
        h.port.updateCategoryMetadata.mock.calls[0];
      expect([String(id), revision, updateTx]).toEqual([
        String(CATEGORY_ID),
        3,
        tx,
      ]);
      expect(JSON.stringify(change)).toBe(
        JSON.stringify({
          set: {
            name: 'Trips',
            name_normalized: 'trips',
            image: 'https://media.example/new-icon.png',
          },
          unset: { image_asset: 1 },
        }),
      );
      expect(h.mediaCleanup.journalLegacyReplacements).toHaveBeenCalledWith(
        expect.objectContaining({
          references: ['https://media.example/old-icon.png'],
        }),
        tx,
      );
      expect(h.port.reserveLegacyAlias.mock.calls[0][0]).toMatchObject({
        category_id: CATEGORY_ID,
        source_key: 'trips',
        request_key: expect.stringMatching(/^legacy-category-rename:/),
      });
    });

    it.each([
      ['another category that holds the name', 'otherCategoryByNormalizedName'],
      ['a tombstoned alias of the name', 'tombstonedAlias'],
      ['an inactive alias of the name', 'inactiveAlias'],
      [
        'an alias of the name that another category holds',
        'aliasOfAnotherCategory',
      ],
    ] as const)(
      '%s alone refuses the rename with 409, before any touch or write',
      async (_name, guard) => {
        const h = makeHarness();
        h.port[guard].mockResolvedValueOnce({ _id: 'held' });

        await expect(
          h.service.updateLegacyCategoryMetadata(String(CATEGORY_ID), {
            name: 'Trips',
            image: 'https://media.example/new-icon.png',
          }),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(h.mediaRegistry.touchAttach).not.toHaveBeenCalled();
        expect(h.port.updateCategoryMetadata).not.toHaveBeenCalled();
        expect(h.mediaCleanup.processRequest).not.toHaveBeenCalled();
      },
    );

    it('a compare-and-set that matched nothing answers the revision conflict inside the run, with no journal and no cleanup', async () => {
      const h = makeHarness();
      h.port.updateCategoryMetadata.mockResolvedValueOnce(null);

      await expect(
        h.service.updateLegacyCategoryMetadata(String(CATEGORY_ID), {
          image: 'https://media.example/new-icon.png',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_REVISION_CONFLICT',
        }),
      });
      expect(h.mediaCleanup.journalLegacyReplacements).not.toHaveBeenCalled();
      expect(h.mediaCleanup.processRequest).not.toHaveBeenCalled();
    });
  });
});
