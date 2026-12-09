import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import { CategoryIntegrityModule } from './category-integrity.module';
import {
  MongoPolicyMediaCleanupAdapter,
  POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER,
} from './policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupPort } from './policy-media-cleanup.port';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';

/**
 * #6462 Part 4: how the service uses `PolicyMediaCleanupPort`. CI runs this;
 * the replica-set specs show the same on MongoDB.
 */
const OWNER_ID = new Types.ObjectId('646240000000000000000901');
const ASSET: CommandOwnedStoredMediaAsset = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'aggregate-owner-p',
  owner_attempt_token: 'aggregate-attempt-p',
  url: 'https://media.example/categories/port.png',
  bucket: 'media',
  object_key: `categories/aggregate-owner-p/aggregate-attempt-p/${'a'.repeat(64)}.png`,
  sha256: 'a'.repeat(64),
  original_name: 'port.png',
  content_type: 'image/png',
};
const LEGACY = {
  provider: 'legacy-unverified',
  ownership: 'legacy-unverified',
  url: 'https://legacy.example/port.png',
  object_key: 'legacy-reference/port',
  sha256: 'b'.repeat(64),
  original_name: 'legacy-reference-port',
};
const tx: TransactionToken = { kind: 'transaction-token' };

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('646240000000000000000902'),
    owner_type: 'category',
    owner_id: OWNER_ID,
    request_key: 'cleanup-request-p',
    payload_hash: 'c'.repeat(64),
    attempt_token: 'cleanup-attempt-p',
    reason: 'replaced-after-commit',
    asset: ASSET,
    status: 'pending',
    attempts: 0,
    ...overrides,
  };
}

function makeHarness() {
  const order: string[] = [];
  const port = {
    journalOnce: jest.fn(async (entry: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      ...entry,
      status: 'pending',
      attempts: 0,
    })),
    pendingForRequest: jest.fn(async () => {
      order.push('pendingForRequest');
      return [] as unknown[];
    }),
    pendingBatch: jest.fn(async () => {
      order.push('pendingBatch');
      return [] as unknown[];
    }),
    lifecycleCommandOwns: jest.fn(async () => false),
    mediaWriteCommandOwns: jest.fn(async () => false),
    quarantine: jest.fn(async () => true),
    release: jest.fn(async () => true),
    // #6462 Part 5: a row no longer pending at the claim is left alone.
    stillPending: jest.fn(async () => false),
  };
  const callerSessions = {
    journalOnceInSession: jest.fn(async (entry: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      ...entry,
    })),
  };
  const integrityFence = {
    assertReady: jest.fn(async () => {
      order.push('assertReady');
    }),
    withIntegrityMutation: jest.fn(),
    withIntegrityMutationWithTx: jest.fn(
      async (fn: (token: TransactionToken) => Promise<unknown>) => fn(tx),
    ),
  };
  const registry = { beginDelete: jest.fn(), beginDeleteInSession: jest.fn() };
  const service = new PolicyMediaCleanupService(
    { deleteCommandOwnedStrict: jest.fn() } as never,
    registry as never,
    integrityFence as never,
    port as never,
    callerSessions as never,
  );
  return { service, port, callerSessions, integrityFence, registry, order };
}

const ownedInput = {
  owner_type: 'category' as const,
  owner_id: OWNER_ID,
  request_key: '  aggregate-cleanup-p  ',
  payload_hash: 'd'.repeat(64),
  attempt_token: 'aggregate-cleanup-attempt-p',
  reason: 'replaced-after-commit' as const,
  assets: [ASSET],
};

describe('PolicyMediaCleanupService on its port (#6462 Part 4)', () => {
  it('journals through the port with a token and never through the session bridge', async () => {
    const h = makeHarness();
    const rows = await h.service.journalCommandOwnedAssets(ownedInput, tx);
    expect(rows).toHaveLength(1);
    expect(h.port.journalOnce).toHaveBeenCalledTimes(1);
    expect(h.port.journalOnce).toHaveBeenCalledWith(
      {
        owner_type: 'category',
        owner_id: OWNER_ID,
        request_key: 'aggregate-cleanup-p',
        payload_hash: 'd'.repeat(64),
        attempt_token: 'aggregate-cleanup-attempt-p',
        reason: 'replaced-after-commit',
        asset: ASSET,
        reconciliation_required: false,
      },
      tx,
    );
    expect(h.port.journalOnce.mock.calls[0][0].owner_id).toBe(OWNER_ID);
    expect(h.callerSessions.journalOnceInSession).not.toHaveBeenCalled();
  });

  it("journals through the session bridge with a caller's session and never through the port", async () => {
    const h = makeHarness();
    const session = { id: 'caller-session' };
    await h.service.journalLegacyReplacements(
      {
        owner_type: 'offer',
        owner_id: OWNER_ID,
        request_key: 'offer-cleanup-p',
        attempt_token: 'offer-cleanup-attempt-p',
        reason: 'offer-replaced',
        references: [LEGACY.url],
      },
      session as never,
    );
    expect(h.callerSessions.journalOnceInSession).toHaveBeenCalledWith(
      expect.objectContaining({
        owner_type: 'offer',
        reason: 'offer-replaced',
        reconciliation_required: false,
        asset: expect.objectContaining({ url: LEGACY.url }),
      }),
      session,
    );
    expect(h.port.journalOnce).not.toHaveBeenCalled();
  });

  it('journals an uncertain upload through the port outside a transaction, held with its reason', async () => {
    const h = makeHarness();
    await h.service.journalUncertainUploads({
      owner_type: 'brand',
      owner_id: OWNER_ID,
      request_key: 'brand-upload-p',
      attempt_token: 'brand-upload-attempt-p',
      references: [LEGACY.url],
    });
    expect(h.port.journalOnce).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'ambiguous-upload',
        reconciliation_required: true,
        last_error:
          'Transaction outcome is uncertain; fresh media was retained for explicit reconciliation',
      }),
      null,
    );
    expect(h.callerSessions.journalOnceInSession).not.toHaveBeenCalled();
  });

  it('a journal the store answers with no row throws', async () => {
    const h = makeHarness();
    h.port.journalOnce.mockResolvedValueOnce(null as never);
    await expect(
      h.service.journalCommandOwnedAssets(ownedInput, tx),
    ).rejects.toThrow('Policy media cleanup journal was not created');
  });

  it('reads the trimmed request through the port only after the fence is ready', async () => {
    const h = makeHarness();
    await expect(
      h.service.processRequest('  cleanup-request-p '),
    ).resolves.toEqual({ deleted: 0, pending: 0 });
    expect(h.port.pendingForRequest).toHaveBeenCalledWith('cleanup-request-p');
    expect(h.order).toEqual(['assertReady', 'pendingForRequest']);
  });

  it.each([
    [undefined, 25],
    [7, 7],
    [0, 1],
    [-5, 1],
    [500, 100],
  ])('a retry batch of %s reads at most %s rows', async (limit, expected) => {
    const h = makeHarness();
    await h.service.retryPendingLegacyReplacements(limit as number);
    expect(h.port.pendingBatch).toHaveBeenCalledWith(expected);
    expect(h.order).toEqual(['assertReady', 'pendingBatch']);
  });

  it.each([
    ['precommit-failure', 'abandoned'],
    ['replaced-after-commit', 'committed'],
    ['content-delete', 'committed'],
    ['offer-replaced', 'committed'],
  ])(
    'a %s cleanup asks for an %s owner command, then releases the unproven row',
    async (reason, owner) => {
      const h = makeHarness();
      h.port.pendingForRequest.mockResolvedValueOnce([pendingRow({ reason })]);
      await expect(
        h.service.processRequest('cleanup-request-p'),
      ).resolves.toEqual({ deleted: 0, pending: 1 });
      const proof = {
        owner,
        owner_key: ASSET.owner_key,
        owner_attempt_token: ASSET.owner_attempt_token,
        object_key: ASSET.object_key,
        url: ASSET.url,
        sha256: ASSET.sha256,
      };
      expect(h.port.lifecycleCommandOwns).toHaveBeenCalledWith(proof);
      expect(h.port.mediaWriteCommandOwns).toHaveBeenCalledWith(proof);
      expect(h.port.release).toHaveBeenCalledWith(
        expect.objectContaining({ _id: pendingRow()._id }),
        'The original media owner command and exact attempt could not be proven; automatic deletion was refused',
        tx,
      );
      expect(h.integrityFence.withIntegrityMutation).not.toHaveBeenCalled();
    },
  );

  it('a lifecycle owner proves the row without the media write read', async () => {
    const h = makeHarness();
    h.port.pendingForRequest.mockResolvedValueOnce([pendingRow()]);
    h.port.lifecycleCommandOwns.mockResolvedValueOnce(true);
    await h.service.processRequest('cleanup-request-p');
    expect(h.port.mediaWriteCommandOwns).not.toHaveBeenCalled();
    expect(h.port.release).not.toHaveBeenCalled();
    // The claim's run went through the token mutation, not the session bridge.
    expect(h.port.stillPending).toHaveBeenCalledWith(
      expect.objectContaining({ _id: pendingRow()._id }),
      tx,
    );
    expect(h.integrityFence.withIntegrityMutation).not.toHaveBeenCalled();
    expect(h.registry.beginDeleteInSession).not.toHaveBeenCalled();
  });

  it('quarantines a legacy row through the port inside the token mutation', async () => {
    const h = makeHarness();
    const row = pendingRow({ asset: LEGACY, reason: 'offer-replaced' });
    h.port.pendingForRequest.mockResolvedValueOnce([row]);
    await expect(
      h.service.processRequest('cleanup-request-p'),
    ).resolves.toEqual({ deleted: 0, pending: 1 });
    expect(h.port.quarantine).toHaveBeenCalledWith(
      row,
      'Legacy/unverified media is retained for explicit reconciliation; automatic deletion is forbidden',
      tx,
    );
    expect(h.integrityFence.withIntegrityMutationWithTx).toHaveBeenCalledTimes(
      1,
    );
    expect(h.integrityFence.withIntegrityMutation).not.toHaveBeenCalled();
    expect(h.port.lifecycleCommandOwns).not.toHaveBeenCalled();
  });

  it.each([
    ['quarantine', { asset: LEGACY }, 'Cleanup quarantine fence was lost'],
    ['release', {}, 'Cleanup release fence was lost'],
  ] as const)(
    'a lost %s fence throws its own message',
    async (method, overrides, message) => {
      const h = makeHarness();
      h.port.pendingForRequest.mockResolvedValueOnce([pendingRow(overrides)]);
      h.port[method].mockResolvedValueOnce(false);
      await expect(
        h.service.processRequest('cleanup-request-p'),
      ).rejects.toThrow(message);
    },
  );

  it('a store failure from a port read reaches the caller unchanged', async () => {
    const h = makeHarness();
    const failure = Object.assign(new Error('store down'), { code: 2 });
    h.port.pendingForRequest.mockRejectedValueOnce(failure);
    await expect(h.service.processRequest('cleanup-request-p')).rejects.toBe(
      failure,
    );
    h.port.pendingBatch.mockRejectedValueOnce(failure);
    await expect(h.service.retryPendingLegacyReplacements()).rejects.toBe(
      failure,
    );
  });

  it('the module provides the cleanup port and the session bridge', () => {
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        CategoryIntegrityModule,
      ) as unknown[]) ?? [];
    expect(providers).toContain(MongoPolicyMediaCleanupAdapter);
    expect(providers).toContainEqual(
      expect.objectContaining({ provide: PolicyMediaCleanupPort }),
    );
    expect(providers).toContain(POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER);
    expect(providers).toContain(PolicyMediaCleanupService);
  });
});
