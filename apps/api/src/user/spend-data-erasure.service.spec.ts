import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { SpendBankConnection } from 'src/spend-data/schemas/spend-bank-connection.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendImportJob } from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';

import { SaltEdgeCustomerClient } from './salt-edge-customer.client';
import { SPEND_DATA_ERASURE_PORT_PROVIDER } from './spend-data-erasure.mongo.adapter';
import { SpendDataErasureService } from './spend-data-erasure.service';

/**
 * #2232 gap 1: PDPA s.33 erasure must reach the aggregator.
 *
 * Deleting a GoGoCash account used to drop only our own copy of the imported
 * bank data; the Salt Edge customer (and every consent on it) survived, with
 * no route left to erase it once the row holding `saltedge_customer_id` was
 * gone. These tests pin the fix and, above all, its ORDERING.
 *
 * #6834 step 2 moved the purge out of the removed GoGoSpend module, next to
 * account deletion. The service is built through Nest here, with a distinct
 * stub behind each model token, so a crossed `@InjectModel` token (the wallet
 * model injected where the transactions belong) fails a named test.
 */
describe('SpendDataErasureService.purgeForUser: Salt Edge erasure and the five Spend collections', () => {
  const userId = new Types.ObjectId();

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function harness(options?: {
    connections?: Array<{ saltedge_customer_id?: string }>;
    configured?: boolean;
    deleteCustomer?: jest.Mock;
    /** Injects no client, so the service builds its own from the env. */
    defaultClient?: boolean;
  }) {
    /** Records the interleaving of the read, the remote revoke and each write. */
    const calls: string[] = [];

    const connections = options?.connections ?? [
      { saltedge_customer_id: 'cus-1' },
    ];
    const deleteCustomer =
      options?.deleteCustomer ??
      jest.fn(async () => {
        calls.push('saltedge:delete');
        return true;
      });
    const saltEdge = {
      isConfigured: () => options?.configured ?? true,
      deleteCustomer,
    };

    const deleteManyRecorder = (label: string) =>
      jest.fn(async () => {
        calls.push(`local:${label}`);
        return { deletedCount: 0 };
      });
    const bankConnectionModel = {
      find: jest.fn(() => ({
        lean: () => ({
          exec: async () => {
            calls.push('read:bankConnections');
            return connections;
          },
        }),
      })),
      deleteMany: deleteManyRecorder('bankConnections'),
    };
    const jobModel = {
      updateMany: jest.fn(async () => {
        calls.push('local:jobsFailed');
        return { modifiedCount: 0 };
      }),
      deleteMany: deleteManyRecorder('jobs'),
    };
    const txModel = { deleteMany: deleteManyRecorder('tx') };
    const walletModel = { deleteMany: deleteManyRecorder('wallets') };
    const categoryModel = { deleteMany: deleteManyRecorder('categories') };

    const moduleRef = await Test.createTestingModule({
      providers: [
        SpendDataErasureService,
        SPEND_DATA_ERASURE_PORT_PROVIDER,
        { provide: getModelToken(SpendImportJob.name), useValue: jobModel },
        { provide: getModelToken(SpendWallet.name), useValue: walletModel },
        {
          provide: getModelToken(SpendCategory.name),
          useValue: categoryModel,
        },
        { provide: getModelToken(SpendTx.name), useValue: txModel },
        {
          provide: getModelToken(SpendBankConnection.name),
          useValue: bankConnectionModel,
        },
        ...(options?.defaultClient
          ? []
          : [{ provide: SaltEdgeCustomerClient, useValue: saltEdge }]),
      ],
    }).compile();

    return {
      service: moduleRef.get(SpendDataErasureService),
      calls,
      deleteCustomer,
      jobModel,
      txModel,
      walletModel,
      categoryModel,
      bankConnectionModel,
    };
  }

  it('revokes the Salt Edge customer stored on the connection row', async () => {
    const { service, deleteCustomer } = await harness();

    await service.purgeForUser(userId);

    expect(deleteCustomer).toHaveBeenCalledWith('cus-1');
  });

  /**
   * The regression that matters. `saltedge_customer_id` lives only on the row
   * being deleted, so a purge that dropped local rows first would leave an
   * un-erasable orphan at the aggregator.
   */
  it('revokes remotely BEFORE deleting the row that holds the customer id', async () => {
    const { service, calls } = await harness();

    await service.purgeForUser(userId);

    expect(calls).toContain('saltedge:delete');
    expect(calls).toContain('local:bankConnections');
    expect(calls.indexOf('saltedge:delete')).toBeLessThan(
      calls.indexOf('local:bankConnections'),
    );
  });

  it('reads, revokes, fails the in-flight jobs, then deletes all five collections, in that order', async () => {
    const { service, calls } = await harness();

    await service.purgeForUser(userId);

    expect(calls).toEqual([
      'read:bankConnections',
      'saltedge:delete',
      'local:jobsFailed',
      'local:jobs',
      'local:tx',
      'local:wallets',
      'local:categories',
      'local:bankConnections',
    ]);
  });

  /**
   * Every read and write names this member alone, and each one reaches the
   * collection its model token names: with a crossed token, a stub would see
   * a call it does not have or one meant for another collection.
   */
  it('scopes every read and write to the member, each on its own model', async () => {
    const h = await harness();

    await h.service.purgeForUser(userId);

    expect(h.bankConnectionModel.find).toHaveBeenCalledTimes(1);
    expect(h.bankConnectionModel.find).toHaveBeenCalledWith(
      { user_id: userId },
      { saltedge_customer_id: 1 },
    );
    expect(h.jobModel.updateMany).toHaveBeenCalledTimes(1);
    expect(h.jobModel.updateMany).toHaveBeenCalledWith(
      { user_id: userId, status: { $in: ['queued', 'running'] } },
      {
        $set: {
          status: 'failed',
          error_code: 'ACCOUNT_DELETED',
          finished_at: expect.any(Date),
        },
        $unset: { payload: 1 },
      },
    );
    for (const model of [
      h.jobModel,
      h.txModel,
      h.walletModel,
      h.categoryModel,
      h.bankConnectionModel,
    ]) {
      expect(model.deleteMany).toHaveBeenCalledTimes(1);
      expect(model.deleteMany).toHaveBeenCalledWith({ user_id: userId });
    }
  });

  it('deduplicates repeated customer ids into one revoke', async () => {
    const { service, deleteCustomer } = await harness({
      connections: [
        { saltedge_customer_id: 'cus-dup' },
        { saltedge_customer_id: 'cus-dup' },
        { saltedge_customer_id: 'cus-other' },
      ],
    });

    await service.purgeForUser(userId);

    expect(deleteCustomer).toHaveBeenCalledTimes(2);
    expect(deleteCustomer.mock.calls.map((c) => c[0]).sort()).toEqual([
      'cus-dup',
      'cus-other',
    ]);
  });

  /**
   * Erasure of OUR copy cannot be contingent on a third party being up, and
   * this runs inside the deletion sweep: throwing would block every member
   * queued behind this one.
   */
  it('still purges local rows when the remote revoke fails, and logs the orphan', async () => {
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const deleteCustomer = jest
      .fn()
      .mockRejectedValue(new Error('saltedge_406'));
    const { service, txModel, bankConnectionModel } = await harness({
      deleteCustomer,
    });

    await expect(service.purgeForUser(userId)).resolves.toBeUndefined();

    expect(txModel.deleteMany).toHaveBeenCalledWith({ user_id: userId });
    expect(bankConnectionModel.deleteMany).toHaveBeenCalledWith({
      user_id: userId,
    });
    expect(errors.mock.calls).toEqual([
      [
        `Salt Edge erasure failed for customer cus-1 (user ${userId.toHexString()}); local rows still purged, retry by hand: saltedge_406`,
      ],
    ]);
  });

  it('skips the aggregator entirely when Salt Edge is not configured', async () => {
    const { service, deleteCustomer, txModel, bankConnectionModel } =
      await harness({
        configured: false,
      });

    await service.purgeForUser(userId);

    expect(bankConnectionModel.find).not.toHaveBeenCalled();
    expect(deleteCustomer).not.toHaveBeenCalled();
    expect(txModel.deleteMany).toHaveBeenCalledWith({ user_id: userId });
  });

  it('ignores connection rows carrying no customer id', async () => {
    const { service, deleteCustomer } = await harness({
      connections: [{}, { saltedge_customer_id: '  ' }],
    });

    await service.purgeForUser(userId);

    expect(deleteCustomer).not.toHaveBeenCalled();
  });

  describe('each failure alone', () => {
    it('given the connection read fails > then the purge rejects before any revoke or write', async () => {
      const h = await harness();
      h.bankConnectionModel.find.mockImplementation(() => ({
        lean: () => ({
          exec: async () => {
            throw new Error('mongo unreachable');
          },
        }),
      }));

      await expect(h.service.purgeForUser(userId)).rejects.toThrow(
        'mongo unreachable',
      );

      expect(h.deleteCustomer).not.toHaveBeenCalled();
      expect(h.calls).toEqual([]);
    });

    it('given failing the in-flight jobs fails > then the purge rejects and deletes nothing', async () => {
      const h = await harness();
      h.jobModel.updateMany.mockRejectedValue(new Error('mongo unreachable'));

      await expect(h.service.purgeForUser(userId)).rejects.toThrow(
        'mongo unreachable',
      );

      expect(h.calls).toEqual(['read:bankConnections', 'saltedge:delete']);
    });

    it.each([
      ['jobs', 'jobModel'],
      ['tx', 'txModel'],
      ['wallets', 'walletModel'],
      ['categories', 'categoryModel'],
      ['bankConnections', 'bankConnectionModel'],
    ] as const)(
      'given the %s delete fails > then the purge rejects, so the sweep retries the account',
      async (_label, model) => {
        const h = await harness();
        h[model].deleteMany.mockRejectedValue(new Error('mongo unreachable'));

        await expect(h.service.purgeForUser(userId)).rejects.toThrow(
          'mongo unreachable',
        );
      },
    );
  });

  describe('with no client injected (as in the module graph)', () => {
    const previousId = process.env.SALT_EDGE_APP_ID;
    const previousSecret = process.env.SALT_EDGE_SECRET;
    let previousFetch: typeof globalThis.fetch;

    beforeEach(() => {
      previousFetch = globalThis.fetch;
    });

    afterEach(() => {
      globalThis.fetch = previousFetch;
      if (previousId === undefined) delete process.env.SALT_EDGE_APP_ID;
      else process.env.SALT_EDGE_APP_ID = previousId;
      if (previousSecret === undefined) delete process.env.SALT_EDGE_SECRET;
      else process.env.SALT_EDGE_SECRET = previousSecret;
    });

    it('builds its own client from the env: with no keys it calls nobody and still erases the rows', async () => {
      delete process.env.SALT_EDGE_APP_ID;
      delete process.env.SALT_EDGE_SECRET;
      const fetchMock = jest.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const h = await harness({ defaultClient: true });

      await h.service.purgeForUser(userId);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(h.bankConnectionModel.find).not.toHaveBeenCalled();
      expect(h.bankConnectionModel.deleteMany).toHaveBeenCalledWith({
        user_id: userId,
      });
    });

    it('builds its own client from the env: with both keys it sends DELETE /customers/{id}', async () => {
      process.env.SALT_EDGE_APP_ID = 'app';
      process.env.SALT_EDGE_SECRET = 'secret';
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ data: { customer_id: 'cus-1', deleted: true } }),
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const h = await harness({ defaultClient: true });

      await h.service.purgeForUser(userId);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://www.saltedge.com/api/v6/customers/cus-1');
      expect(init.method).toBe('DELETE');
    });
  });
});
