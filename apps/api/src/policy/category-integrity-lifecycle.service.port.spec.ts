import { createHash } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { CategoryIntegrityPort } from './category-integrity.port';
import { CategoryIntegrityService } from './category-integrity.service';

/**
 * #6462 Part 10. The lifecycle commands (`deleteContent`, `retire`, `purge`,
 * `deleteContentLegacy`) on stand-ins for the category integrity port, the
 * fence, the cleanup journal and the transaction port, so CI (which skips the
 * replica-set specs) sees each branch: the replay read outside the run, the
 * order and the token inside it, each handler's writes, and the duplicate
 * that ends the run, answered from a read outside it. A refusal that is no
 * duplicate reaches the caller unchanged.
 */

const T0 = new Date('2026-11-21T05:00:00.000Z');
const RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const CATEGORY_ID = new Types.ObjectId('646210000000000000070011');

function hashOf(
  operation: 'delete-content' | 'retire' | 'purge',
  expectedRevision: number,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        operation,
        category_id: String(CATEGORY_ID),
        expected_revision: expectedRevision,
      }),
    )
    .digest('hex');
}

const ownedBanner = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'category-aggregate:port:banner',
  owner_attempt_token: 'port-attempt',
  url: 'https://media.example/port-banner.png',
  bucket: 'media',
  object_key: 'categories/port/banner.png',
  sha256: 'a'.repeat(64),
  original_name: 'port-banner.png',
};
const ownedIcon = {
  ...ownedBanner,
  owner_key: 'category-aggregate:port:icon',
  url: 'https://media.example/port-icon.png',
  object_key: 'categories/port/icon.png',
  original_name: 'port-icon.png',
};

const ACTIVE = {
  _id: CATEGORY_ID,
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  lifecycle_status: 'active',
  revision: 3,
  banner: ownedBanner.url,
  banner_asset: ownedBanner,
};
const RETIRED = {
  _id: CATEGORY_ID,
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  lifecycle_status: 'retired',
  revision: 4,
  purge_after: new Date(T0.getTime() - 1),
  image_asset: ownedIcon,
  banner_asset: ownedBanner,
};

function makeHarness(options: { category?: Record<string, unknown> } = {}) {
  const order: string[] = [];
  const tokens: TransactionToken[] = [];
  const transactions = {
    run: jest.fn(async (fn: (tx: TransactionToken) => Promise<unknown>) => {
      const tx = { kind: 'transaction-token' } as TransactionToken;
      tokens.push(tx);
      order.push('run');
      const value = await fn(tx);
      order.push('run settled');
      return value;
    }),
  };
  const category = options.category ?? ACTIVE;
  const port = {
    lifecycleCommand: jest.fn().mockResolvedValue(null),
    categoryAtRevision: jest.fn().mockResolvedValue(category),
    categoryById: jest.fn().mockResolvedValue(category),
    insertLifecycleCommand: jest.fn().mockResolvedValue(undefined),
    commitLifecycleCommand: jest.fn().mockResolvedValue({ _id: 'committed' }),
    clearCategoryContent: jest.fn().mockResolvedValue({
      ...category,
      revision: 4,
      banner: undefined,
      banner_asset: undefined,
    }),
    deleteCategoryPolicy: jest.fn().mockResolvedValue(1),
    retireCategory: jest.fn().mockResolvedValue({
      ...category,
      lifecycle_status: 'retired',
      revision: 4,
    }),
    retireCategoryAliases: jest.fn().mockResolvedValue(undefined),
    deleteCategoryPolicies: jest.fn().mockResolvedValue(undefined),
    purgeRetiredCategory: jest.fn().mockResolvedValue(1),
    purgeCategoryAliases: jest.fn().mockResolvedValue(undefined),
    activeCategory: jest.fn().mockResolvedValue(category),
    categoryNames: jest.fn().mockResolvedValue(null),
    aliasKeys: jest.fn().mockResolvedValue(['trips']),
    offerIdsByPolicyCategory: jest.fn().mockResolvedValue([]),
    offerIdsByNormalizedCategory: jest.fn().mockResolvedValue([]),
  };
  for (const [name, method] of Object.entries(port)) {
    const original = method.getMockImplementation();
    method.mockImplementation(async (...args: unknown[]) => {
      order.push(name);
      return original ? original(...args) : undefined;
    });
  }
  const fence = {
    assertReady: jest.fn(async () => {
      order.push('assertReady');
    }),
    fenceReady: jest.fn(async () => {
      order.push('fenceReady');
    }),
  };
  const mediaCleanup = {
    journalCommandOwnedAssets: jest.fn(async () => {
      order.push('journalCommandOwnedAssets');
      return [{ _id: 'journal' }];
    }),
  };
  const service = new CategoryIntegrityService(
    mediaCleanup as never,
    {} as never,
    fence as never,
    port as unknown as CategoryIntegrityPort,
    {} as never,
    transactions as never,
  );
  /** The token of the one run, which every write inside it must carry. */
  const runToken = () => {
    expect(tokens).toHaveLength(1);
    return tokens[0];
  };
  return {
    service,
    port,
    fence,
    mediaCleanup,
    transactions,
    order,
    runToken,
  };
}

describe('CategoryIntegrityService lifecycle on its ports (#6462 Part 10)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: T0,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const contentDto = { request_key: 'port-content', expected_revision: 3 };

  describe('the run of each command', () => {
    it('reads the command outside any run, then fences, reads, inserts, writes and commits inside one run with its token', async () => {
      const h = makeHarness();

      await h.service.deleteContent(String(CATEGORY_ID), contentDto);

      expect(h.order).toEqual([
        'assertReady',
        'lifecycleCommand',
        'run',
        'fenceReady',
        'lifecycleCommand',
        'categoryAtRevision',
        'insertLifecycleCommand',
        'clearCategoryContent',
        'deleteCategoryPolicy',
        'journalCommandOwnedAssets',
        'commitLifecycleCommand',
        'run settled',
      ]);
      const tx = h.runToken();
      expect(h.port.lifecycleCommand.mock.calls).toEqual([
        ['port-content'],
        ['port-content', tx],
      ]);
      expect(h.fence.fenceReady).toHaveBeenCalledWith(tx);
      expect(h.port.categoryAtRevision).toHaveBeenCalledWith(
        CATEGORY_ID,
        'active',
        3,
        tx,
      );
      expect(h.port.insertLifecycleCommand).toHaveBeenCalledWith(
        {
          request_key: 'port-content',
          payload_hash: hashOf('delete-content', 3),
          category_id: CATEGORY_ID,
          operation: 'delete-content',
          status: 'processing',
          attempt_token: expect.any(String),
          attempts: 1,
        },
        tx,
      );
      const insert = h.port.insertLifecycleCommand.mock.calls[0][0] as {
        attempt_token: string;
      };
      expect(Object.keys(insert)).toEqual([
        'request_key',
        'payload_hash',
        'category_id',
        'operation',
        'status',
        'attempt_token',
        'attempts',
      ]);
      expect(h.port.commitLifecycleCommand).toHaveBeenCalledWith(
        {
          request_key: 'port-content',
          payload_hash: hashOf('delete-content', 3),
          operation: 'delete-content',
          attempt_token: insert.attempt_token,
        },
        expect.objectContaining({ request_key: 'port-content' }),
        tx,
      );
    });

    it('a purge reads the category among the retired ones', async () => {
      const h = makeHarness({ category: RETIRED });

      await h.service.purge(String(CATEGORY_ID), {
        request_key: 'port-purge',
        expected_revision: 4,
      });

      expect(h.port.categoryAtRevision).toHaveBeenCalledWith(
        CATEGORY_ID,
        'retired',
        4,
        h.runToken(),
      );
    });

    it('a committed command answers before any run', async () => {
      const h = makeHarness();
      const response = { request_key: 'port-content', answered: 'before' };
      h.port.lifecycleCommand.mockResolvedValueOnce({
        _id: 'stored',
        request_key: 'port-content',
        payload_hash: hashOf('delete-content', 3),
        operation: 'delete-content',
        status: 'committed',
        response,
      });

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).resolves.toBe(response);

      expect(h.transactions.run).not.toHaveBeenCalled();
    });

    it.each([
      ['another payload hash', { payload_hash: hashOf('delete-content', 2) }],
      [
        'the same hash under another operation',
        { operation: 'retire' as const },
      ],
    ])(
      'a key stored with %s answers 409 before any run',
      async (_name, fields) => {
        const h = makeHarness();
        h.port.lifecycleCommand.mockResolvedValueOnce({
          _id: 'stored',
          request_key: 'port-content',
          payload_hash: hashOf('delete-content', 3),
          operation: 'delete-content',
          status: 'committed',
          response: { answered: 'never' },
          ...fields,
        });

        await expect(
          h.service.deleteContent(String(CATEGORY_ID), contentDto),
        ).rejects.toMatchObject({
          status: 409,
          message:
            'request_key was already used for a different policy command',
        });
        expect(h.transactions.run).not.toHaveBeenCalled();
      },
    );

    it('a command committed inside the run answers its response with no write', async () => {
      const h = makeHarness();
      const response = { request_key: 'port-content', answered: 'inside' };
      h.port.lifecycleCommand
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          _id: 'stored',
          request_key: 'port-content',
          payload_hash: hashOf('delete-content', 3),
          operation: 'delete-content',
          status: 'committed',
          response,
        });

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).resolves.toBe(response);

      expect(h.port.insertLifecycleCommand).not.toHaveBeenCalled();
      expect(h.port.clearCategoryContent).not.toHaveBeenCalled();
    });

    it.each([
      ['another payload hash', { payload_hash: hashOf('delete-content', 2) }],
      [
        'the same hash under another operation',
        { operation: 'retire' as const },
      ],
    ])(
      'a command stored with %s after the read before the run answers 409 inside the run, with no write',
      async (_name, fields) => {
        const h = makeHarness();
        h.port.lifecycleCommand
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            _id: 'rival',
            request_key: 'port-content',
            payload_hash: hashOf('delete-content', 3),
            operation: 'delete-content',
            status: 'committed',
            response: { answered: 'never' },
            ...fields,
          });

        await expect(
          h.service.deleteContent(String(CATEGORY_ID), contentDto),
        ).rejects.toMatchObject({
          status: 409,
          message:
            'request_key was already used for a different policy command',
        });
        expect(h.port.lifecycleCommand.mock.calls[1]).toEqual([
          'port-content',
          h.runToken(),
        ]);
        expect(h.port.insertLifecycleCommand).not.toHaveBeenCalled();
      },
    );

    it('a command still processing inside the run answers 409 with no write', async () => {
      const h = makeHarness();
      h.port.lifecycleCommand
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          _id: 'stored',
          request_key: 'port-content',
          payload_hash: hashOf('delete-content', 3),
          operation: 'delete-content',
          status: 'processing',
        });

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        status: 409,
        message: 'This policy command is still processing',
      });
      expect(h.port.insertLifecycleCommand).not.toHaveBeenCalled();
    });

    it('a category at no such revision answers 404 when it is missing and 409 when it changed, reading it by id in the run', async () => {
      const missing = makeHarness();
      missing.port.categoryAtRevision.mockResolvedValueOnce(null);
      missing.port.categoryById.mockResolvedValueOnce(null);
      await expect(
        missing.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(missing.port.categoryById).toHaveBeenCalledWith(
        CATEGORY_ID,
        missing.runToken(),
      );

      const changed = makeHarness();
      changed.port.categoryAtRevision.mockResolvedValueOnce(null);
      await expect(
        changed.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_REVISION_CONFLICT',
        }),
      });
      for (const h of [missing, changed]) {
        expect(h.port.insertLifecycleCommand).not.toHaveBeenCalled();
      }
    });

    it('a commit that matched nothing answers 409: the command was taken over', async () => {
      const h = makeHarness();
      h.port.commitLifecycleCommand.mockResolvedValueOnce(null);

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        status: 409,
        message: 'Policy command ownership was lost',
      });
    });

    it('refused input never reaches the store', async () => {
      const h = makeHarness();

      for (const [id, dto] of [
        ['not-an-id', contentDto],
        [String(CATEGORY_ID), { request_key: '  ', expected_revision: 3 }],
        [String(CATEGORY_ID), { request_key: 'k', expected_revision: 0 }],
        [String(CATEGORY_ID), { request_key: 'k', expected_revision: '3' }],
      ] as const) {
        await expect(
          h.service.deleteContent(id, dto as never),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(h.order).toEqual([]);
    });
  });

  describe('a duplicate request key ends the run', () => {
    const winner = (fields: Record<string, unknown>) => ({
      _id: 'winner',
      request_key: 'port-content',
      payload_hash: hashOf('delete-content', 3),
      operation: 'delete-content',
      ...fields,
    });

    it('answers the committed winner from a read outside the run', async () => {
      const h = makeHarness();
      const response = { request_key: 'port-content', answered: 'winner' };
      h.port.insertLifecycleCommand.mockRejectedValueOnce(
        new DuplicateKeyError(),
      );
      h.port.lifecycleCommand
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner({ status: 'committed', response }));

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).resolves.toBe(response);

      // Read again after the run ended, with no token.
      expect(h.port.lifecycleCommand).toHaveBeenCalledTimes(3);
      expect(h.port.lifecycleCommand.mock.calls[2]).toEqual(['port-content']);
      expect(h.order).not.toContain('run settled');
      expect(h.port.clearCategoryContent).not.toHaveBeenCalled();
    });

    it('answers 409 when the winner has no answer yet', async () => {
      const h = makeHarness();
      h.port.insertLifecycleCommand.mockRejectedValueOnce(
        new DuplicateKeyError(),
      );
      h.port.lifecycleCommand
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner({ status: 'processing' }));

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        status: 409,
        message: 'request_key collided with another policy command',
      });
    });

    it('answers 409 when the key is gone by the time it is read again', async () => {
      const h = makeHarness();
      h.port.insertLifecycleCommand.mockRejectedValueOnce(
        new DuplicateKeyError(),
      );

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        status: 409,
        message: 'request_key collided with another policy command',
      });
    });

    it('answers 409 for the key when the winner holds another command', async () => {
      const h = makeHarness();
      h.port.insertLifecycleCommand.mockRejectedValueOnce(
        new DuplicateKeyError(),
      );
      h.port.lifecycleCommand
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          winner({
            status: 'committed',
            payload_hash: hashOf('delete-content', 2),
          }),
        );

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        status: 409,
        message: 'request_key was already used for a different policy command',
      });
    });

    it('a duplicate from any write of the run is answered the same way', async () => {
      const h = makeHarness();
      const response = { request_key: 'port-content', answered: 'winner' };
      h.port.deleteCategoryPolicy.mockRejectedValueOnce(
        new DuplicateKeyError(),
      );
      h.port.lifecycleCommand
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner({ status: 'committed', response }));

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).resolves.toBe(response);
    });

    it('a store refusal that is no duplicate reaches the caller unchanged, with no read after the run', async () => {
      const h = makeHarness();
      const refusal = Object.assign(new Error('the store refuses'), {
        code: 121,
      });
      h.port.insertLifecycleCommand.mockRejectedValueOnce(refusal);

      const error = await h.service
        .deleteContent(String(CATEGORY_ID), contentDto)
        .then(
          () => undefined,
          (reason: unknown) => reason,
        );

      expect(error).toBe(refusal);
      expect(h.port.lifecycleCommand).toHaveBeenCalledTimes(2);
    });

    it("the run's own 409 reaches the caller unchanged, with no read after the run", async () => {
      const h = makeHarness();
      h.port.categoryAtRevision.mockResolvedValueOnce(null);

      const error = await h.service
        .deleteContent(String(CATEGORY_ID), contentDto)
        .then(
          () => undefined,
          (reason: unknown) => reason,
        );

      expect(error).toBeInstanceOf(ConflictException);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(h.port.lifecycleCommand).toHaveBeenCalledTimes(2);
    });
  });

  describe('deleteContent', () => {
    it('clears the content at the expected revision, deletes the policy and journals the command-owned banner, each with the run token', async () => {
      const h = makeHarness();

      const answer = await h.service.deleteContent(
        String(CATEGORY_ID),
        contentDto,
      );

      const tx = h.runToken();
      expect(h.port.clearCategoryContent).toHaveBeenCalledWith(
        CATEGORY_ID,
        3,
        tx,
      );
      expect(h.port.deleteCategoryPolicy).toHaveBeenCalledWith(CATEGORY_ID, tx);
      const insert = h.port.insertLifecycleCommand.mock.calls[0][0] as {
        attempt_token: string;
      };
      expect(h.mediaCleanup.journalCommandOwnedAssets).toHaveBeenCalledWith(
        {
          owner_type: 'category',
          owner_id: CATEGORY_ID,
          request_key: 'port-content',
          payload_hash: hashOf('delete-content', 3),
          attempt_token: insert.attempt_token,
          reason: 'content-delete',
          assets: [ownedBanner],
        },
        tx,
      );
      expect(answer).toEqual({
        request_key: 'port-content',
        operation: 'delete-content',
        category: {
          _id: String(CATEGORY_ID),
          name: 'Travel Deals',
          name_normalized: 'travel deals',
          lifecycle_status: 'active',
          revision: 4,
        },
        policy_deleted: true,
        cleanup_scheduled: 1,
      });
    });

    it('no policy deleted answers policy_deleted false', async () => {
      const h = makeHarness();
      h.port.deleteCategoryPolicy.mockResolvedValueOnce(0);

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).resolves.toMatchObject({ policy_deleted: false });
    });

    it('a content clear that matched nothing answers 409 and deletes no policy', async () => {
      const h = makeHarness();
      h.port.clearCategoryContent.mockResolvedValueOnce(null);

      await expect(
        h.service.deleteContent(String(CATEGORY_ID), contentDto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_REVISION_CONFLICT',
        }),
      });
      expect(h.port.deleteCategoryPolicy).not.toHaveBeenCalled();
      expect(h.mediaCleanup.journalCommandOwnedAssets).not.toHaveBeenCalled();
    });
  });

  describe('retire', () => {
    const retireDto = { request_key: 'port-retire', expected_revision: 3 };

    it('counts references in the run with its token, retires with both times and tombstones the aliases at the same time', async () => {
      const h = makeHarness();

      const answer = await h.service.retire(String(CATEGORY_ID), retireDto);

      const tx = h.runToken();
      // The normalized name comes from the category: no names read.
      expect(h.port.categoryNames).not.toHaveBeenCalled();
      expect(h.port.aliasKeys).toHaveBeenCalledWith(CATEGORY_ID, tx);
      expect(h.port.offerIdsByPolicyCategory).toHaveBeenCalledWith(
        String(CATEGORY_ID),
        tx,
      );
      expect(h.port.offerIdsByNormalizedCategory).toHaveBeenCalledWith(
        ['travel deals', 'trips'],
        tx,
      );
      expect(h.port.retireCategory).toHaveBeenCalledWith(
        CATEGORY_ID,
        3,
        { retired_at: T0, purge_after: new Date(T0.getTime() + RETENTION_MS) },
        tx,
      );
      const [, , retirement] = h.port.retireCategory.mock.calls[0] as [
        unknown,
        unknown,
        { retired_at: Date },
      ];
      expect(h.port.retireCategoryAliases).toHaveBeenCalledWith(
        CATEGORY_ID,
        retirement.retired_at,
        tx,
      );
      expect(h.port.retireCategoryAliases.mock.calls[0][1]).toBe(
        retirement.retired_at,
      );
      expect(answer).toMatchObject({
        request_key: 'port-retire',
        operation: 'retire',
        reference_counts: {
          offer_policy_category_id: 0,
          offer_categories_normalized: 0,
          unique_offers: 0,
        },
      });
    });

    it('a category with no name reads its names in the run', async () => {
      const h = makeHarness({
        category: { ...ACTIVE, name: undefined, name_normalized: undefined },
      });

      await h.service.retire(String(CATEGORY_ID), retireDto);

      expect(h.port.categoryNames).toHaveBeenCalledWith(
        CATEGORY_ID,
        h.runToken(),
      );
    });

    it('a referenced category answers 409 with the counts and retires nothing', async () => {
      const h = makeHarness();
      h.port.offerIdsByNormalizedCategory.mockResolvedValueOnce(['offer-a']);

      await expect(
        h.service.retire(String(CATEGORY_ID), retireDto),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_REFERENCED',
          reference_counts: {
            offer_policy_category_id: 0,
            offer_categories_normalized: 1,
            unique_offers: 1,
          },
        }),
      });
      expect(h.port.retireCategory).not.toHaveBeenCalled();
      expect(h.port.retireCategoryAliases).not.toHaveBeenCalled();
    });

    it('a retire that matched nothing answers 409 and tombstones no alias', async () => {
      const h = makeHarness();
      h.port.retireCategory.mockResolvedValueOnce(null);

      await expect(
        h.service.retire(String(CATEGORY_ID), retireDto),
      ).rejects.toBeInstanceOf(HttpException);
      expect(h.port.retireCategoryAliases).not.toHaveBeenCalled();
    });
  });

  describe('purge', () => {
    const purgeDto = { request_key: 'port-purge', expected_revision: 4 };

    it('journals both objects, deletes the policies, the category up to now and tombstones the aliases purged now, each with the run token', async () => {
      const h = makeHarness({ category: RETIRED });

      const answer = await h.service.purge(String(CATEGORY_ID), purgeDto);

      const tx = h.runToken();
      expect(h.order.slice(-6)).toEqual([
        'journalCommandOwnedAssets',
        'deleteCategoryPolicies',
        'purgeRetiredCategory',
        'purgeCategoryAliases',
        'commitLifecycleCommand',
        'run settled',
      ]);
      expect(h.mediaCleanup.journalCommandOwnedAssets).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'category-purge',
          assets: [ownedIcon, ownedBanner],
        }),
        tx,
      );
      // The reference counts read inside the run, with its token.
      expect(h.port.categoryNames).not.toHaveBeenCalled();
      expect(h.port.aliasKeys).toHaveBeenCalledWith(CATEGORY_ID, tx);
      expect(h.port.offerIdsByPolicyCategory).toHaveBeenCalledWith(
        String(CATEGORY_ID),
        tx,
      );
      expect(h.port.offerIdsByNormalizedCategory).toHaveBeenCalledWith(
        ['travel deals', 'trips'],
        tx,
      );
      expect(h.port.deleteCategoryPolicies).toHaveBeenCalledWith(
        CATEGORY_ID,
        tx,
      );
      expect(h.port.purgeRetiredCategory).toHaveBeenCalledWith(
        CATEGORY_ID,
        4,
        T0,
        tx,
      );
      expect(h.port.purgeCategoryAliases).toHaveBeenCalledWith(
        CATEGORY_ID,
        T0,
        tx,
      );
      expect(answer).toEqual({
        request_key: 'port-purge',
        operation: 'purge',
        category_id: String(CATEGORY_ID),
        purged: true,
        cleanup_scheduled: 2,
        reference_counts: {
          offer_policy_category_id: 0,
          offer_categories_normalized: 0,
          unique_offers: 0,
        },
      });
    });

    it.each([
      ['still running', { purge_after: new Date(T0.getTime() + 1) }],
      ['never set', { purge_after: undefined }],
    ])('a retention %s answers 409 before any write', async (_name, fields) => {
      const h = makeHarness({ category: { ...RETIRED, ...fields } });

      await expect(
        h.service.purge(String(CATEGORY_ID), purgeDto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_RETENTION_ACTIVE',
        }),
      });
      expect(h.mediaCleanup.journalCommandOwnedAssets).not.toHaveBeenCalled();
      expect(h.port.deleteCategoryPolicies).not.toHaveBeenCalled();
    });

    it('a category delete that matched nothing answers 409 and tombstones no alias', async () => {
      const h = makeHarness({ category: RETIRED });
      h.port.purgeRetiredCategory.mockResolvedValueOnce(0);

      await expect(
        h.service.purge(String(CATEGORY_ID), purgeDto),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'POLICY_CATEGORY_REVISION_CONFLICT',
        }),
      });
      expect(h.port.purgeCategoryAliases).not.toHaveBeenCalled();
    });
  });

  describe('deleteContentLegacy', () => {
    it('reads the active category outside any run, then deletes its content under a fresh key at its revision', async () => {
      const h = makeHarness();

      await h.service.deleteContentLegacy(String(CATEGORY_ID));

      expect(h.port.activeCategory.mock.calls).toEqual([[CATEGORY_ID]]);
      expect(h.order.slice(0, 4)).toEqual([
        'assertReady',
        'activeCategory',
        'assertReady',
        'lifecycleCommand',
      ]);
      const insert = h.port.insertLifecycleCommand.mock.calls[0][0] as {
        request_key: string;
        payload_hash: string;
      };
      expect(insert.request_key).toMatch(
        new RegExp(`^legacy-delete:${String(CATEGORY_ID)}:3:[0-9a-f-]{36}$`),
      );
      expect(insert.payload_hash).toBe(hashOf('delete-content', 3));
    });

    it('a missing or retired category answers 404 before any run', async () => {
      const h = makeHarness();
      h.port.activeCategory.mockResolvedValueOnce(null);

      await expect(
        h.service.deleteContentLegacy(String(CATEGORY_ID)),
      ).rejects.toMatchObject({
        status: 404,
        message: 'Category not found or inactive',
      });
      expect(h.transactions.run).not.toHaveBeenCalled();
    });
  });

  describe('referenceCounts', () => {
    it('reads through the port with the token it is given, and with none outside a run', async () => {
      const h = makeHarness();
      const tx = { kind: 'transaction-token' } as TransactionToken;

      await h.service.referenceCounts(CATEGORY_ID, tx);
      await h.service.referenceCounts(CATEGORY_ID);

      for (const read of [
        h.port.categoryNames,
        h.port.aliasKeys,
        h.port.offerIdsByPolicyCategory,
        h.port.offerIdsByNormalizedCategory,
      ]) {
        expect(read).toHaveBeenCalledTimes(2);
        expect(read.mock.calls[0].at(-1)).toBe(tx);
        expect(read.mock.calls[1].at(-1)).toBeUndefined();
      }
    });
  });
});
