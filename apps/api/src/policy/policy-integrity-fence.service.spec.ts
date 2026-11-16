import { ServiceUnavailableException } from '@nestjs/common';

import type { TransactionPort } from 'src/data-access/transaction.port';

import type {
  FenceEpochOutcome,
  FenceMarkerPresence,
  PolicyIndexInventory,
  PolicyIntegrityFencePort,
} from './policy-integrity-fence.port';
import type { PolicyFenceCallerSession } from './policy-integrity-fence.session';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import type { PolicyTransactionCapability } from './policy-transaction-capability';

function index(
  name: string,
  key: Record<string, number>,
  options: {
    unique?: boolean;
    partial?: Record<string, unknown>;
  } = {},
): Record<string, unknown> {
  return {
    name,
    key,
    ...(options.unique === undefined ? {} : { unique: options.unique }),
    ...(options.partial ? { partialFilterExpression: options.partial } : {}),
  };
}

function readyInventories(
  drop: string | undefined = undefined,
): PolicyIndexInventory[] {
  const lists: PolicyIndexInventory[] = [
    [
      index(
        'policy_category_name_normalized_v2',
        { name_normalized: 1 },
        {
          unique: true,
          partial: { name_normalized: { $type: 'string' } },
        },
      ),
    ],
    [
      index('policy_category_id_1', { policy_category_id: 1 }),
      index('categories_normalized_1', { categories_normalized: 1 }),
    ],
    [
      index(
        'policy_category_source_identity_v2',
        { source: 1, source_key: 1 },
        { unique: true },
      ),
      index('policy_category_source_category_id_v2', { category_id: 1 }),
    ],
    [index('policy_integrity_state_key_v2', { key: 1 }, { unique: true })],
    [index('category_id_1', { category_id: 1 }, { unique: true })],
    [index('request_key_1', { request_key: 1 }, { unique: true })],
    [
      index('request_key_1', { request_key: 1 }, { unique: true }),
      index(
        'planned_asset_owner_1_attempt_1_object_1',
        {
          'planned_assets.asset.owner_key': 1,
          'planned_assets.asset.owner_attempt_token': 1,
          'planned_assets.asset.object_key': 1,
        },
        { partial: { 'planned_assets.asset.object_key': { $type: 'string' } } },
      ),
    ],
    [
      index(
        'request_key_1_payload_hash_1_attempt_token_1_reason_1_asset.object_key_1',
        {
          request_key: 1,
          payload_hash: 1,
          attempt_token: 1,
          reason: 1,
          'asset.object_key': 1,
        },
        {
          unique: true,
          partial: { 'asset.object_key': { $type: 'string' } },
        },
      ),
    ],
    [
      index(
        'policy_media_asset_registry_url_hash_v1',
        { url_hash: 1 },
        { unique: true },
      ),
      index('policy_media_asset_registry_state_lease_v1', {
        state: 1,
        delete_lease_expires_at: 1,
      }),
    ],
  ];
  if (!drop) return lists;
  return lists.map((list) => list.filter((entry) => entry.name !== drop));
}

function make(
  options: {
    capability?: PolicyTransactionCapability;
    marker?: FenceMarkerPresence;
    inventories?:
      PolicyIndexInventory[] | (() => Promise<PolicyIndexInventory[]>);
    epoch?: FenceEpochOutcome;
    run?: TransactionPort['run'];
  } = {},
) {
  const fence: PolicyIntegrityFencePort = {
    transactionCapability: jest.fn(
      async (): Promise<PolicyTransactionCapability> =>
        options.capability ?? {
          supported: true,
          topology: 'replica-set',
        },
    ),
    readyMarker: jest.fn(async () => options.marker ?? 'present'),
    indexInventories: jest.fn(async (): Promise<PolicyIndexInventory[]> =>
      typeof options.inventories === 'function'
        ? options.inventories()
        : (options.inventories ?? readyInventories()),
    ),
    incrementWriteEpoch: jest.fn(async () => options.epoch ?? 'incremented'),
  };
  const callerSessions: PolicyFenceCallerSession = {
    incrementWriteEpochInSession: jest.fn(
      async () => options.epoch ?? 'incremented',
    ),
  };
  const transactions: TransactionPort = {
    run: jest.fn(
      options.run ?? (async (fn) => fn({ kind: 'transaction-token' })),
    ),
  };
  return {
    fence,
    callerSessions,
    transactions,
    service: new PolicyIntegrityFenceService(
      fence,
      callerSessions,
      transactions,
    ),
  };
}

describe('PolicyIntegrityFenceService', () => {
  it('rejects a caller session when the marker is no longer ready', async () => {
    const session = { id: 'caller-session' };
    const { service, callerSessions, fence } = make({ epoch: 'absent' });

    await expect(service.fenceReady(session as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(callerSessions.incrementWriteEpochInSession).toHaveBeenCalledWith(
      session,
    );
    expect(fence.incrementWriteEpoch).not.toHaveBeenCalled();
  });

  it('rejects a token when the marker is no longer ready', async () => {
    const tx = { kind: 'transaction-token' as const };
    const { service, fence, callerSessions } = make({ epoch: 'absent' });

    await expect(service.fenceReady(tx)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'POLICY_CATEGORY_INTEGRITY_NOT_READY',
        reason: 'Migration marker changed during the mutation',
      }),
    });
    expect(fence.incrementWriteEpoch).toHaveBeenCalledWith(tx);
    expect(callerSessions.incrementWriteEpochInSession).not.toHaveBeenCalled();
  });

  it('does not open a transaction when readiness fails', async () => {
    const { service, transactions } = make({
      capability: {
        supported: false,
        topology: 'standalone',
        reason: 'MongoDB is not a replica set or mongos',
      },
    });

    await expect(
      service.withIntegrityMutation(async () => 'no'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'POLICY_TRANSACTIONS_UNSUPPORTED',
      }),
    });
    expect(transactions.run).not.toHaveBeenCalled();
  });

  it('fences inside the transaction, then hands the writer that session', async () => {
    const order: string[] = [];
    const tx = { kind: 'transaction-token' as const };
    const { service, fence } = make({
      run: async (fn) => {
        order.push('run');
        return fn(tx);
      },
    });
    (fence.incrementWriteEpoch as jest.Mock).mockImplementation(async () => {
      order.push('epoch');
      return 'incremented';
    });
    // A lookalike token has no MongoDB session, so the writer is not entered.
    await expect(
      service.withIntegrityMutation(async () => {
        order.push('writer');
        return 'kept';
      }),
    ).rejects.toThrow('not a MongoDB transaction token');
    expect(order).toEqual(['run', 'epoch']);
  });

  it('caches a ready answer and a refusal for ten seconds', async () => {
    const ready = make();
    await ready.service.assertReady();
    await ready.service.assertReady();
    expect(ready.fence.transactionCapability).toHaveBeenCalledTimes(1);

    const refused = make({ marker: 'absent' });
    await expect(refused.service.assertReady()).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Durable migration marker is absent or stale',
      }),
    });
    await expect(refused.service.assertReady()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(refused.fence.readyMarker).toHaveBeenCalledTimes(1);
  });

  it('maps a failed index inventory and a missing index to the readiness error', async () => {
    const failed = make({
      inventories: async () => {
        throw new Error('listIndexes down');
      },
    });
    await expect(failed.service.assertReady(true)).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Required index inventory failed',
      }),
    });

    const missing = make({
      inventories: readyInventories('policy_category_id_1'),
    });
    await expect(missing.service.assertReady(true)).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Required exact indexes are incomplete',
        missing: ['offers.policy_category_id_1'],
      }),
    });
  });

  it('a forced missing-index check evicts a warm ready answer', async () => {
    const harness = make();
    const inventories = harness.fence.indexInventories as jest.Mock;
    await harness.service.assertReady();
    inventories.mockResolvedValue(readyInventories('policy_category_id_1'));

    await expect(harness.service.assertReady(true)).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Required exact indexes are incomplete',
        missing: ['offers.policy_category_id_1'],
      }),
    });
    const reads = inventories.mock.calls.length;
    await expect(harness.service.assertReady()).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Required exact indexes are incomplete',
      }),
    });
    expect(inventories).toHaveBeenCalledTimes(reads);
  });

  it('a forced inventory failure evicts a warm ready answer', async () => {
    const harness = make();
    const inventories = harness.fence.indexInventories as jest.Mock;
    await harness.service.assertReady();
    inventories.mockRejectedValue(new Error('listIndexes down'));

    await expect(harness.service.assertReady(true)).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Required index inventory failed',
      }),
    });
    const reads = inventories.mock.calls.length;
    await expect(harness.service.assertReady()).rejects.toMatchObject({
      response: expect.objectContaining({
        reason: 'Required index inventory failed',
      }),
    });
    expect(inventories).toHaveBeenCalledTimes(reads);
  });

  it('reads the inventories again once ten seconds have passed', async () => {
    jest.useFakeTimers({ now: 0 });
    try {
      const harness = make();
      await harness.service.assertReady();
      expect(harness.fence.indexInventories).toHaveBeenCalledTimes(1);

      jest.setSystemTime(9_999);
      await harness.service.assertReady();
      expect(harness.fence.indexInventories).toHaveBeenCalledTimes(1);

      jest.setSystemTime(10_000);
      await harness.service.assertReady();
      expect(harness.fence.indexInventories).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
