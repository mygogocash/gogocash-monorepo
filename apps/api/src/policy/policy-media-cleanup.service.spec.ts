import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import { PolicyMediaCleanupService } from './policy-media-cleanup.service';

/**
 * `PolicyMediaCleanupService` on a stand-in `PolicyMediaCleanupPort`
 * (#6462 Part 5): the worker's claim, finish and failure release, and the two
 * compensations. CI runs this; `policy-media-cleanup.service.mongo.spec.ts`
 * shows the same transactions on a real replica set.
 *
 * The fence stand-in mints a new token for each run and records, for each
 * run, the calls made inside it and whether `fn` rejected. The media
 * stand-in records whether a run was open when it was called.
 */
const OWNER_ID = new Types.ObjectId('507f1f77bcf86cd799439011');
const CATEGORY_ID = new Types.ObjectId('507f1f77bcf86cd799439012');
const ASSET: CommandOwnedStoredMediaAsset = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'aggregate-create-1',
  owner_attempt_token: 'aggregate-attempt-1',
  url: 'https://media.example/categories/owned.png',
  bucket: 'media',
  object_key: `categories/aggregate-create-1/aggregate-attempt-1/${'a'.repeat(64)}.png`,
  sha256: 'a'.repeat(64),
  original_name: 'owned.png',
  content_type: 'image/png',
};
const SECOND: CommandOwnedStoredMediaAsset = {
  ...ASSET,
  url: 'https://media.example/brands/second.png',
  object_key: `brands/aggregate-create-1/aggregate-attempt-1/${'b'.repeat(64)}.png`,
  sha256: 'b'.repeat(64),
  original_name: 'second.png',
};
const DELETE_TOKEN = 'delete-token-1';
const UNTRACKED =
  'Media registry ownership is untracked; automatic deletion is forbidden';

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('507f1f77bcf86cd799439021'),
    owner_type: 'category',
    owner_id: OWNER_ID,
    category_id: OWNER_ID,
    request_key: 'cleanup-request-1',
    payload_hash: 'b'.repeat(64),
    attempt_token: 'cleanup-attempt-1',
    reason: 'legacy-category-replaced',
    asset: ASSET,
    status: 'pending',
    attempts: 0,
    reconciliation_required: false,
    ...overrides,
  };
}

function mediaWriteCommand(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('507f1f77bcf86cd799439031'),
    request_key: 'offer-write-1',
    payload_hash: 'c'.repeat(64),
    owner_type: 'offer',
    owner_id: OWNER_ID,
    status: 'compensating',
    compensation_token: 'comp-token-1',
    attempt_token: ASSET.owner_attempt_token,
    planned_assets: [
      { role: 'logo', folder: 'brands', asset: ASSET },
      { role: 'banner', folder: 'brand-banners', asset: SECOND },
    ],
    ...overrides,
  };
}

function lifecycleCommand(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('507f1f77bcf86cd799439041'),
    request_key: 'aggregate-save-1',
    payload_hash: 'd'.repeat(64),
    category_id: CATEGORY_ID,
    status: 'compensating',
    compensation_token: 'comp-token-2',
    attempt_token: 'aggregate-attempt-2',
    upload_state: 'confirmed',
    planned_asset: ASSET,
    ...overrides,
  };
}

type Run = {
  tx: TransactionToken;
  calls: string[];
  outcome?: 'resolved' | { rejected: unknown };
};

function makeHarness() {
  const runs: Run[] = [];
  let open: Run | undefined;
  const events: string[] = [];

  /**
   * What the service is handed: each call is noted, in the run that is open,
   * and then answered by the mock the test configures.
   */
  function seen<T extends Record<string, jest.Mock>>(mocks: T, prefix = ''): T {
    return Object.fromEntries(
      Object.entries(mocks).map(([name, mock]) => [
        name,
        (...args: unknown[]) => {
          events.push(`${prefix}${name}`);
          open?.calls.push(`${prefix}${name}`);
          return mock(...args);
        },
      ]),
    ) as T;
  }

  const port = {
    journalOnce: jest.fn(async (entry: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      ...entry,
      status: 'pending',
      attempts: 0,
    })),
    pendingForRequest: jest.fn(async (_requestKey: string) => [] as unknown[]),
    pendingBatch: jest.fn(async (_limit: number) => [] as unknown[]),
    lifecycleCommandOwns: jest.fn(async () => false),
    mediaWriteCommandOwns: jest.fn(async () => false),
    quarantine: jest.fn(async () => true),
    release: jest.fn(async () => true),
    stillPending: jest.fn(async () => true),
    holdUntracked: jest.fn(async () => true),
    noteReferenced: jest.fn(async () => true),
    claimWorker: jest.fn(async () => true),
    completeDeleted: jest.fn(async () => true),
    releaseWorker: jest.fn(async () => true),
    compensatingMediaWrite: jest.fn(async () => mediaWriteCommand() as unknown),
    failMediaWrite: jest.fn(async () => true),
    compensatingLifecycle: jest.fn(async () => lifecycleCommand() as unknown),
    failLifecycle: jest.fn(async () => true),
  };
  const callerSessions = {
    journalOnceInSession: jest.fn(async (entry: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      ...entry,
    })),
  };
  const registry = {
    beginDelete: jest.fn(
      async () =>
        ({
          claimed: true,
          delete_token: DELETE_TOKEN,
          registry: { state: 'deleting' },
          references: { categories: 0, offers: 0, brands: 0, total: 0 },
        }) as unknown,
    ),
    finalizeDeleted: jest.fn(async () => true),
    failDelete: jest.fn(async () => true),
    beginDeleteInSession: jest.fn(async () => {
      throw new Error('the session claim must not be used');
    }),
  };
  const integrityFence = {
    assertReady: jest.fn(async () => undefined),
    withIntegrityMutation: jest.fn(async () => {
      throw new Error('the session bridge must not be used');
    }),
    withIntegrityMutationWithTx: jest.fn(
      async (fn: (tx: TransactionToken) => Promise<unknown>) => {
        const run: Run = {
          tx: { kind: 'transaction-token' } as TransactionToken,
          calls: [],
        };
        runs.push(run);
        events.push('run:start');
        open = run;
        try {
          const value = await fn(run.tx);
          run.outcome = 'resolved';
          return value;
        } catch (error) {
          run.outcome = { rejected: error };
          throw error;
        } finally {
          open = undefined;
          events.push('run:end');
        }
      },
    ),
  };
  const media = {
    deleteCommandOwnedStrict: jest.fn(
      async (_asset: unknown, _folder: unknown) => undefined,
    ),
  };
  const service = new PolicyMediaCleanupService(
    {
      deleteCommandOwnedStrict: (...args: [unknown, unknown]) => {
        events.push(open ? 'media.delete:INSIDE-A-RUN' : 'media.delete');
        return media.deleteCommandOwnedStrict(...args);
      },
    } as never,
    seen(registry, 'registry.') as never,
    {
      ...seen({ assertReady: integrityFence.assertReady }),
      withIntegrityMutation: integrityFence.withIntegrityMutation,
      withIntegrityMutationWithTx: integrityFence.withIntegrityMutationWithTx,
    } as never,
    seen(port) as never,
    seen(callerSessions) as never,
  );
  return {
    service,
    port,
    callerSessions,
    registry,
    integrityFence,
    media,
    runs,
    events,
  };
}

type Harness = ReturnType<typeof makeHarness>;

/** One pending row whose owner a committed lifecycle command proves. */
function provenRow(h: Harness, overrides: Record<string, unknown> = {}) {
  const row = pendingRow(overrides);
  h.port.pendingForRequest.mockResolvedValueOnce([row]);
  h.port.lifecycleCommandOwns.mockResolvedValueOnce(true);
  return row;
}

/** The row fence the service passes: the row as the worker read it. */
const sameRow = (row: Record<string, unknown>) =>
  expect.objectContaining({ _id: row._id, attempt_token: row.attempt_token });

describe('PolicyMediaCleanupService (#6462 Part 5, on its port)', () => {
  describe('journals', () => {
    it('rejects an object-valued journal key before reaching the store', async () => {
      const h = makeHarness();
      await expect(
        h.service.journalCommandOwnedAssets(
          {
            owner_type: 'category',
            owner_id: OWNER_ID,
            request_key: { $ne: null } as unknown as string,
            payload_hash: 'b'.repeat(64),
            attempt_token: 'cleanup-attempt-1',
            reason: 'precommit-failure',
            assets: [ASSET],
          },
          { kind: 'transaction-token' } as TransactionToken,
        ),
      ).rejects.toThrow();
      expect(h.port.journalOnce).not.toHaveBeenCalled();
      expect(h.callerSessions.journalOnceInSession).not.toHaveBeenCalled();
    });

    it("journals a caller's session through the bridge with the complete cleanup identity", async () => {
      const h = makeHarness();
      const session = { id: 'caller-session' };
      await h.service.journalCommandOwnedAssets(
        {
          owner_type: 'category',
          owner_id: OWNER_ID,
          request_key: ' cleanup-request-1 ',
          payload_hash: 'b'.repeat(64),
          attempt_token: 'cleanup-attempt-1',
          reason: 'precommit-failure',
          assets: [ASSET],
        },
        session as never,
      );
      expect(h.callerSessions.journalOnceInSession).toHaveBeenCalledWith(
        {
          owner_type: 'category',
          owner_id: OWNER_ID,
          request_key: 'cleanup-request-1',
          payload_hash: 'b'.repeat(64),
          attempt_token: 'cleanup-attempt-1',
          reason: 'precommit-failure',
          asset: ASSET,
          reconciliation_required: false,
        },
        session,
      );
      expect(h.port.journalOnce).not.toHaveBeenCalled();
    });

    it('keeps compatibility uncertain-upload rows outside the automatic worker', async () => {
      const h = makeHarness();
      await h.service.journalUncertainUploads({
        owner_type: 'offer',
        owner_id: OWNER_ID,
        request_key: 'uncertain-request-1',
        attempt_token: 'uncertain-attempt-1',
        references: ['https://media.example/uncertain.png'],
      });
      expect(h.port.journalOnce).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'ambiguous-upload',
          reconciliation_required: true,
        }),
        null,
      );
      await expect(
        h.service.processRequest('uncertain-request-1'),
      ).resolves.toEqual({ deleted: 0, pending: 0 });
    });
  });

  describe("the worker's claim, finish and failure release", () => {
    it('deletes only after proving the owner and claiming both fences, with no run open', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 1,
        pending: 0,
      });
      expect(h.events).toEqual([
        'assertReady',
        'pendingForRequest',
        'lifecycleCommandOwns',
        'run:start',
        'stillPending',
        'registry.beginDelete',
        'claimWorker',
        'run:end',
        'media.delete',
        'run:start',
        'registry.finalizeDeleted',
        'completeDeleted',
        'run:end',
      ]);
      const [claim, finish] = h.runs;
      expect(h.port.stillPending).toHaveBeenCalledWith(sameRow(row), claim.tx);
      expect(h.registry.beginDelete).toHaveBeenCalledWith(ASSET.url, claim.tx);
      expect(h.port.claimWorker).toHaveBeenCalledWith(
        sameRow(row),
        DELETE_TOKEN,
        claim.tx,
      );
      expect(h.media.deleteCommandOwnedStrict).toHaveBeenCalledWith(
        ASSET,
        'categories',
      );
      expect(h.registry.finalizeDeleted).toHaveBeenCalledWith(
        ASSET.url,
        DELETE_TOKEN,
        finish.tx,
      );
      expect(h.port.completeDeleted).toHaveBeenCalledWith(
        sameRow(row),
        DELETE_TOKEN,
        expect.any(Date),
        finish.tx,
      );
      expect(h.integrityFence.withIntegrityMutation).not.toHaveBeenCalled();
      expect(h.registry.beginDeleteInSession).not.toHaveBeenCalled();
    });

    it('refuses deletion when the original owner command cannot be proven', async () => {
      const h = makeHarness();
      const row = pendingRow();
      h.port.pendingForRequest.mockResolvedValueOnce([row]);
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      expect(h.port.release).toHaveBeenCalledWith(
        sameRow(row),
        expect.stringContaining('original media owner command'),
        h.runs[0].tx,
      );
      expect(h.registry.beginDelete).not.toHaveBeenCalled();
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('fails closed before selecting, claiming, or deleting cleanup work', async () => {
      const h = makeHarness();
      h.integrityFence.assertReady.mockRejectedValueOnce(
        new Error('integrity migration is not ready'),
      );
      await expect(
        h.service.processRequest('cleanup-request-1'),
      ).rejects.toThrow('integrity migration is not ready');
      expect(h.port.pendingForRequest).not.toHaveBeenCalled();
      expect(h.registry.beginDelete).not.toHaveBeenCalled();
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('notes the references when the registry reports one, and deletes nothing', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      h.registry.beginDelete.mockResolvedValueOnce({
        claimed: false,
        reason: 'referenced',
        references: { categories: 0, offers: 0, brands: 1, total: 1 },
      });
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      expect(h.port.noteReferenced).toHaveBeenCalledWith(
        sameRow(row),
        'Media is still globally referenced (1); automatic deletion was refused',
        h.runs[0].tx,
      );
      expect(h.port.claimWorker).not.toHaveBeenCalled();
      expect(h.port.holdUntracked).not.toHaveBeenCalled();
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('holds the row for an operator when the registry does not track the object', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      h.registry.beginDelete.mockResolvedValueOnce({
        claimed: false,
        reason: 'untracked',
      });
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      expect(h.port.holdUntracked).toHaveBeenCalledWith(
        sameRow(row),
        UNTRACKED,
        h.runs[0].tx,
      );
      expect(h.port.noteReferenced).not.toHaveBeenCalled();
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('writes nothing when the registry is busy', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      h.registry.beginDelete.mockResolvedValueOnce({
        claimed: false,
        reason: 'busy',
        references: { categories: 0, offers: 0, brands: 0, total: 0 },
      });
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      expect(h.runs[0].calls).toEqual(['stillPending', 'registry.beginDelete']);
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('leaves a row that is no longer pending at the claim alone', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      h.port.stillPending.mockResolvedValueOnce(false);
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      expect(h.runs[0].calls).toEqual(['stillPending']);
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('a lost worker fence throws its own message and deletes nothing', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      h.port.claimWorker.mockResolvedValueOnce(false);
      await expect(h.service.processRequest(row.request_key)).rejects.toThrow(
        'Cleanup worker fence was lost',
      );
      expect(h.media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
    });

    it('durably releases both fences when strict storage deletion fails', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      const failure = new Error('R2 unavailable');
      h.media.deleteCommandOwnedStrict.mockRejectedValueOnce(failure);
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      const release = h.runs[1];
      expect(release.calls).toEqual(['registry.failDelete', 'releaseWorker']);
      expect(h.registry.failDelete).toHaveBeenCalledWith(
        ASSET.url,
        DELETE_TOKEN,
        failure,
        release.tx,
      );
      expect(h.port.releaseWorker).toHaveBeenCalledWith(
        sameRow(row),
        DELETE_TOKEN,
        'R2 unavailable',
        release.tx,
      );
      expect(h.port.completeDeleted).not.toHaveBeenCalled();
    });

    it.each([
      ['registry', 'Media registry finalize fence was lost'],
      ['cleanup', 'Cleanup finalize fence was lost'],
    ] as const)(
      'a lost %s finish fence rolls the finish back, and the release records its message',
      async (fence, message) => {
        const h = makeHarness();
        const row = provenRow(h);
        if (fence === 'registry') {
          h.registry.finalizeDeleted.mockResolvedValueOnce(false);
        } else {
          h.port.completeDeleted.mockResolvedValueOnce(false);
        }
        await expect(
          h.service.processRequest(row.request_key),
        ).resolves.toEqual({ deleted: 0, pending: 1 });
        expect(h.runs[1].outcome).toEqual({
          rejected: expect.objectContaining({ message }),
        });
        expect(h.port.releaseWorker).toHaveBeenCalledWith(
          sameRow(row),
          DELETE_TOKEN,
          message,
          h.runs[2].tx,
        );
        if (fence === 'registry') {
          expect(h.port.completeDeleted).not.toHaveBeenCalled();
        }
      },
    );

    it.each([
      ['registry', 'Media registry failure fence was lost'],
      ['cleanup', 'Cleanup failure fence was lost'],
    ] as const)(
      'a lost %s failure fence throws its own message',
      async (fence, message) => {
        const h = makeHarness();
        const row = provenRow(h);
        h.media.deleteCommandOwnedStrict.mockRejectedValueOnce(
          new Error('R2 unavailable'),
        );
        if (fence === 'registry') {
          h.registry.failDelete.mockResolvedValueOnce(false);
        } else {
          h.port.releaseWorker.mockResolvedValueOnce(false);
        }
        await expect(h.service.processRequest(row.request_key)).rejects.toThrow(
          message,
        );
        if (fence === 'registry') {
          expect(h.port.releaseWorker).not.toHaveBeenCalled();
        }
      },
    );

    it('reclaims a released cleanup row and completes it exactly once on retry', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      h.port.pendingForRequest.mockResolvedValueOnce([row]);
      h.port.lifecycleCommandOwns.mockResolvedValueOnce(true);
      h.media.deleteCommandOwnedStrict.mockRejectedValueOnce(
        new Error('transient R2 failure'),
      );
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 1,
        pending: 0,
      });
      expect(h.registry.beginDelete).toHaveBeenCalledTimes(2);
      expect(h.media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(2);
      expect(h.port.completeDeleted).toHaveBeenCalledTimes(1);
    });

    it('leaves cleanup retryable when the integrity marker flips before the finish', async () => {
      const h = makeHarness();
      const row = provenRow(h);
      const flipped = new Error('migration marker changed');
      const real =
        h.integrityFence.withIntegrityMutationWithTx.getMockImplementation()!;
      h.integrityFence.withIntegrityMutationWithTx
        .mockImplementationOnce(real)
        .mockRejectedValueOnce(flipped)
        .mockImplementationOnce(real);
      await expect(h.service.processRequest(row.request_key)).resolves.toEqual({
        deleted: 0,
        pending: 1,
      });
      expect(h.registry.failDelete).toHaveBeenCalledWith(
        ASSET.url,
        DELETE_TOKEN,
        flipped,
        h.runs[1].tx,
      );
      expect(h.port.releaseWorker).toHaveBeenCalledWith(
        sameRow(row),
        DELETE_TOKEN,
        'migration marker changed',
        h.runs[1].tx,
      );
    });
  });

  describe('the media write compensation', () => {
    const compensate = (h: Harness) =>
      h.service.compensateMediaWriteCommand('offer-write-1', 'comp-token-1');

    it('journals each planned object under the exact compensating command in its run, then fails the command', async () => {
      const h = makeHarness();
      await expect(compensate(h)).resolves.toBe(true);
      const [journal, failMark] = h.runs;
      expect(h.port.compensatingMediaWrite).toHaveBeenCalledWith(
        'offer-write-1',
        'comp-token-1',
        journal.tx,
      );
      expect(journal.calls).toEqual([
        'compensatingMediaWrite',
        'journalOnce',
        'journalOnce',
      ]);
      for (const [index, asset] of [ASSET, SECOND].entries()) {
        expect(h.port.journalOnce).toHaveBeenNthCalledWith(
          index + 1,
          {
            owner_type: 'offer',
            owner_id: OWNER_ID,
            request_key: 'offer-write-1',
            payload_hash: 'c'.repeat(64),
            attempt_token: ASSET.owner_attempt_token,
            reason: 'precommit-failure',
            asset,
            reconciliation_required: false,
          },
          journal.tx,
        );
      }
      expect(h.port.pendingForRequest).toHaveBeenCalledWith('offer-write-1');
      expect(h.port.failMediaWrite).toHaveBeenCalledWith(
        'offer-write-1',
        'comp-token-1',
        failMark.tx,
      );
      expect(failMark.calls).toEqual(['failMediaWrite']);
      expect(h.callerSessions.journalOnceInSession).not.toHaveBeenCalled();
      expect(h.integrityFence.withIntegrityMutation).not.toHaveBeenCalled();
    });

    it('throws its own message when ownership is lost, and journals and cleans nothing', async () => {
      const h = makeHarness();
      h.port.compensatingMediaWrite.mockResolvedValueOnce(null);
      await expect(compensate(h)).rejects.toThrow(
        'Media compensation ownership was lost',
      );
      expect(h.port.journalOnce).not.toHaveBeenCalled();
      expect(h.port.pendingForRequest).not.toHaveBeenCalled();
      expect(h.port.failMediaWrite).not.toHaveBeenCalled();
    });

    it('answers false and keeps the command while its cleanup is pending', async () => {
      const h = makeHarness();
      h.port.pendingForRequest.mockResolvedValueOnce([pendingRow()]);
      await expect(compensate(h)).resolves.toBe(false);
      expect(h.port.failMediaWrite).not.toHaveBeenCalled();
    });

    it('answers false when its fail mark finds the fence gone', async () => {
      const h = makeHarness();
      h.port.failMediaWrite.mockResolvedValueOnce(false);
      await expect(compensate(h)).resolves.toBe(false);
    });

    it('refuses to journal an invalid planned object', async () => {
      const h = makeHarness();
      h.port.compensatingMediaWrite.mockResolvedValueOnce(
        mediaWriteCommand({
          planned_assets: [{ asset: { ...ASSET, sha256: 'not-a-hash' } }],
        }),
      );
      await expect(compensate(h)).rejects.toThrow(
        'Refusing to journal invalid command-owned media',
      );
      expect(h.port.journalOnce).not.toHaveBeenCalled();
    });
  });

  describe('the lifecycle compensation', () => {
    const compensate = (h: Harness) =>
      h.service.compensateLifecycleCommand('aggregate-save-1', 'comp-token-2');

    it('journals the planned object under the category in its run, then fails the command', async () => {
      const h = makeHarness();
      await expect(compensate(h)).resolves.toBe(true);
      const [journal, failMark] = h.runs;
      expect(h.port.compensatingLifecycle).toHaveBeenCalledWith(
        'aggregate-save-1',
        'comp-token-2',
        journal.tx,
      );
      expect(h.port.journalOnce).toHaveBeenCalledWith(
        {
          owner_type: 'category',
          owner_id: CATEGORY_ID,
          request_key: 'aggregate-save-1',
          payload_hash: 'd'.repeat(64),
          attempt_token: 'aggregate-attempt-2',
          reason: 'precommit-failure',
          asset: ASSET,
          reconciliation_required: false,
        },
        journal.tx,
      );
      expect(h.port.failLifecycle).toHaveBeenCalledWith(
        'aggregate-save-1',
        'comp-token-2',
        failMark.tx,
      );
      expect(h.callerSessions.journalOnceInSession).not.toHaveBeenCalled();
    });

    it('throws its own message when ownership is lost', async () => {
      const h = makeHarness();
      h.port.compensatingLifecycle.mockResolvedValueOnce(null);
      await expect(compensate(h)).rejects.toThrow(
        'Policy compensation ownership was lost',
      );
      expect(h.port.journalOnce).not.toHaveBeenCalled();
      expect(h.port.failLifecycle).not.toHaveBeenCalled();
    });

    it('journals nothing for a command with no planned object, and still fails it', async () => {
      const h = makeHarness();
      h.port.compensatingLifecycle.mockResolvedValueOnce(
        lifecycleCommand({ planned_asset: undefined, upload_state: undefined }),
      );
      await expect(compensate(h)).resolves.toBe(true);
      expect(h.port.journalOnce).not.toHaveBeenCalled();
      expect(h.port.failLifecycle).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'an invalid planned object',
        { planned_asset: { ...ASSET, sha256: 'x' }, upload_state: undefined },
      ],
      [
        'an upload state with no planned object',
        { planned_asset: undefined, upload_state: 'planned' },
      ],
    ])('refuses %s', async (_case, overrides) => {
      const h = makeHarness();
      h.port.compensatingLifecycle.mockResolvedValueOnce(
        lifecycleCommand(overrides),
      );
      await expect(compensate(h)).rejects.toThrow(
        'Policy media journal is invalid; automatic deletion was refused',
      );
      expect(h.port.journalOnce).not.toHaveBeenCalled();
      expect(h.port.failLifecycle).not.toHaveBeenCalled();
    });

    it('answers false and keeps the command while its cleanup is pending', async () => {
      const h = makeHarness();
      h.port.pendingForRequest.mockResolvedValueOnce([pendingRow()]);
      await expect(compensate(h)).resolves.toBe(false);
      expect(h.port.failLifecycle).not.toHaveBeenCalled();
    });
  });

  // #6773 review L-2: in each transaction, a write that itself fails leaves
  // the run rejected with that same error, so nothing commits. A service
  // that caught it would commit the run's other writes.
  describe('a store failure inside a run reaches the caller unchanged', () => {
    const refused = () =>
      Object.assign(new Error('the store refused the write'), { code: 121 });

    it.each([
      [
        'site 1, the media write journal',
        'journalOnce',
        'compensateMediaWriteCommand',
        0,
      ],
      [
        'site 1, the media write read',
        'compensatingMediaWrite',
        'compensateMediaWriteCommand',
        0,
      ],
      [
        'site 2, the media write fail mark',
        'failMediaWrite',
        'compensateMediaWriteCommand',
        1,
      ],
      [
        'site 3, the lifecycle journal',
        'journalOnce',
        'compensateLifecycleCommand',
        0,
      ],
      [
        'site 3, the lifecycle read',
        'compensatingLifecycle',
        'compensateLifecycleCommand',
        0,
      ],
      [
        'site 4, the lifecycle fail mark',
        'failLifecycle',
        'compensateLifecycleCommand',
        1,
      ],
      ['site 5, the pending check', 'stillPending', 'processRequest', 0],
      ['site 5, the worker claim', 'claimWorker', 'processRequest', 0],
      ['site 7, the cleanup release', 'releaseWorker', 'processRequest', 1],
    ] as const)('%s', async (_site, method, entry, runIndex) => {
      const h = makeHarness();
      const failure = refused();
      if (entry === 'processRequest') provenRow(h);
      if (method === 'releaseWorker') {
        h.media.deleteCommandOwnedStrict.mockRejectedValueOnce(
          new Error('R2 unavailable'),
        );
      }
      (h.port[method] as jest.Mock).mockRejectedValueOnce(failure);
      const run =
        entry === 'processRequest'
          ? h.service.processRequest('cleanup-request-1')
          : entry === 'compensateMediaWriteCommand'
            ? h.service.compensateMediaWriteCommand(
                'offer-write-1',
                'comp-token-1',
              )
            : h.service.compensateLifecycleCommand(
                'aggregate-save-1',
                'comp-token-2',
              );
      await expect(run).rejects.toBe(failure);
      expect(h.runs[runIndex].outcome).toEqual({ rejected: failure });
    });

    // #6784 review M-1: the two #6462 Part 4 sites #6773's L-2 named, each
    // with its own write refused inside its run.
    it.each([
      [
        'the quarantine (Part 4), its write',
        'quarantine',
        {
          asset: {
            provider: 'legacy-unverified',
            ownership: 'legacy-unverified',
            url: 'https://legacy.example/unit.png',
          },
        },
      ],
      ['the release (Part 4), its write', 'release', {}],
    ] as const)('%s', async (_site, method, overrides) => {
      const h = makeHarness();
      const failure = refused();
      h.port.pendingForRequest.mockResolvedValueOnce([pendingRow(overrides)]);
      (h.port[method] as jest.Mock).mockRejectedValueOnce(failure);
      await expect(h.service.processRequest('cleanup-request-1')).rejects.toBe(
        failure,
      );
      expect(h.runs).toHaveLength(1);
      expect(h.runs[0].calls).toEqual([method]);
      expect(h.runs[0].outcome).toEqual({ rejected: failure });
    });

    it.each([
      [
        'site 5, the untracked hold',
        'holdUntracked',
        { claimed: false, reason: 'untracked' },
      ],
      [
        'site 5, the reference note',
        'noteReferenced',
        {
          claimed: false,
          reason: 'referenced',
          references: { categories: 1, offers: 0, brands: 0, total: 1 },
        },
      ],
    ] as const)('%s', async (_site, method, claim) => {
      const h = makeHarness();
      const failure = refused();
      provenRow(h);
      h.registry.beginDelete.mockResolvedValueOnce(claim);
      (h.port[method] as jest.Mock).mockRejectedValueOnce(failure);
      await expect(h.service.processRequest('cleanup-request-1')).rejects.toBe(
        failure,
      );
      expect(h.runs[0].outcome).toEqual({ rejected: failure });
    });

    it.each([
      ['site 5, the registry claim', 'beginDelete', 0, false],
      ['site 7, the registry failure mark', 'failDelete', 1, true],
    ] as const)('%s', async (_site, method, runIndex, deleteFails) => {
      const h = makeHarness();
      const failure = refused();
      provenRow(h);
      if (deleteFails) {
        h.media.deleteCommandOwnedStrict.mockRejectedValueOnce(
          new Error('R2 unavailable'),
        );
      }
      h.registry[method].mockRejectedValueOnce(failure);
      await expect(h.service.processRequest('cleanup-request-1')).rejects.toBe(
        failure,
      );
      expect(h.runs[runIndex].outcome).toEqual({ rejected: failure });
    });

    // The finish's failure is caught: the failure release records it.
    it.each([
      ['site 6, the registry finish', 'registry'],
      ['site 6, the cleanup finish', 'cleanup'],
    ] as const)(
      '%s: the run rejects with the failure, and the release records it',
      async (_site, writer) => {
        const h = makeHarness();
        const failure = refused();
        const row = provenRow(h);
        if (writer === 'registry') {
          h.registry.finalizeDeleted.mockRejectedValueOnce(failure);
        } else {
          h.port.completeDeleted.mockRejectedValueOnce(failure);
        }
        await expect(
          h.service.processRequest('cleanup-request-1'),
        ).resolves.toEqual({ deleted: 0, pending: 1 });
        expect(h.runs[1].outcome).toEqual({ rejected: failure });
        expect(h.registry.failDelete).toHaveBeenCalledWith(
          ASSET.url,
          DELETE_TOKEN,
          failure,
          h.runs[2].tx,
        );
        expect(h.port.releaseWorker).toHaveBeenCalledWith(
          sameRow(row),
          DELETE_TOKEN,
          failure.message,
          h.runs[2].tx,
        );
      },
    );
  });

  describe('no media I/O inside a run', () => {
    it.each([
      [
        'a cleanup that deletes',
        (h: Harness) => (
          provenRow(h),
          h.service.processRequest('cleanup-request-1')
        ),
      ],
      [
        'a media write compensation',
        (h: Harness) => {
          provenRow(h);
          return h.service.compensateMediaWriteCommand(
            'offer-write-1',
            'comp-token-1',
          );
        },
      ],
      [
        'a lifecycle compensation',
        (h: Harness) => {
          provenRow(h);
          return h.service.compensateLifecycleCommand(
            'aggregate-save-1',
            'comp-token-2',
          );
        },
      ],
    ])('%s deletes only between runs', async (_flow, run) => {
      const h = makeHarness();
      await run(h);
      expect(h.media.deleteCommandOwnedStrict).toHaveBeenCalled();
      expect(h.events).not.toContain('media.delete:INSIDE-A-RUN');
    });
  });

  it('retryPendingLegacyReplacementsOnSchedule > given CRON_ENABLED=false > then never retries fenced deletions', async () => {
    const originalCronEnabled = process.env.CRON_ENABLED;
    process.env.CRON_ENABLED = 'false';
    try {
      const h = makeHarness();
      const retry = jest
        .spyOn(h.service, 'retryPendingLegacyReplacements')
        .mockResolvedValue({ deleted: 0, pending: 0 });

      await h.service.retryPendingLegacyReplacementsOnSchedule();

      expect(retry).not.toHaveBeenCalled();
    } finally {
      if (originalCronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = originalCronEnabled;
    }
  });
});
