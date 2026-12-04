import { createHash, createHmac } from 'node:crypto';
import {
  ConflictException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { MongoRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.mongo.adapter';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import type { RevenueCatOptions } from './revenuecat.types';

function query<T>(result: T) {
  const chain = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
  };
  chain.lean.mockReturnValue(chain);
  return chain;
}

const now = new Date('2026-08-09T12:00:00.000Z');
const timestamp = Math.floor(now.getTime() / 1_000);
const payload = {
  api_version: '1.0',
  event: {
    id: 'event-1',
    type: 'RENEWAL',
    app_user_id: '11111111-2222-4333-8444-555555555555',
  },
};
const rawBody = Buffer.from(JSON.stringify(payload));
const options: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'test-only',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['gogopass_monthly_thb'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abcd',
  webhookAuthorization: 'Bearer webhook-test-only',
  webhookHmacSecret: 'hmac-test-only',
};

function signature() {
  const digest = createHmac('sha256', options.webhookHmacSecret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

function makeService(
  existing: Record<string, unknown> | null = null,
  claimResult: Record<string, unknown> | null = {
    event_id: 'event-1',
    status: 'processing',
  },
  billingLedger?: { recordWebhookEvent: jest.Mock },
) {
  const inboxModel = {
    create: jest.fn().mockResolvedValue({ event_id: 'event-1' }),
    findOne: jest.fn().mockReturnValue(query(existing)),
    findOneAndUpdate: jest.fn().mockReturnValue(query(claimResult)),
    updateOne: jest.fn().mockReturnValue(query({ modifiedCount: 1 })),
  };
  const entitlements = {
    syncByAppUserIds: jest.fn().mockResolvedValue([{ isActive: true }]),
  };
  const indexReadiness = {
    assertReady: jest.fn().mockResolvedValue(undefined),
  };
  return {
    entitlements,
    inboxModel,
    service: new RevenueCatWebhookService(
      new MongoRevenueCatWebhookInboxAdapter(inboxModel as never),
      entitlements as never,
      options,
      indexReadiness as never,
      billingLedger as never,
    ),
  };
}

function ledgerDouble(outcome: string) {
  return { recordWebhookEvent: jest.fn().mockResolvedValue(outcome) };
}

describe('RevenueCatWebhookService', () => {
  it('authenticates, persists, then reconciles from provider truth', async () => {
    const { entitlements, inboxModel, service } = makeService();

    await expect(
      service.handle({
        authorization: options.webhookAuthorization,
        now,
        payload,
        rawBody,
        signature: signature(),
      }),
    ).resolves.toEqual({
      duplicate: false,
      received: true,
      status: 'processed',
    });
    expect(inboxModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        event_id: 'event-1',
        event_type: 'RENEWAL',
        status: 'received',
      }),
    );
    expect(inboxModel.create.mock.calls[0][0]).not.toHaveProperty(
      'app_user_ids',
    );
    expect(entitlements.syncByAppUserIds).toHaveBeenCalledWith(
      ['11111111-2222-4333-8444-555555555555'],
      now,
    );
    expect(inboxModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        event_id: 'event-1',
        $or: [
          { status: { $in: ['received', 'failed'] } },
          {
            processing_expires_at: { $lte: now },
            status: 'processing',
          },
        ],
      },
      {
        $set: {
          processing_expires_at: new Date('2026-08-09T12:10:00.000Z'),
          processing_lease_id: expect.any(String),
          processing_started_at: now,
          status: 'processing',
        },
        $unset: { failure_code: '', processed_at: '' },
      },
      { returnDocument: 'after', runValidators: true },
    );
    expect(inboxModel.updateOne).toHaveBeenCalledWith(
      {
        event_id: 'event-1',
        processing_lease_id: expect.any(String),
        status: 'processing',
      },
      {
        $set: { processed_at: now, status: 'processed' },
        $unset: {
          failure_code: '',
          processing_expires_at: '',
          processing_lease_id: '',
          processing_started_at: '',
        },
      },
    );
  });

  it('returns retryable failure while another live lease owns the event', async () => {
    const existing = {
      body_sha256: createHash('sha256').update(rawBody).digest('hex'),
      event_id: 'event-1',
      processing_expires_at: new Date('2026-08-09T12:05:00.000Z'),
      status: 'processing',
    };
    const { entitlements, service } = makeService(existing, null);

    await expect(
      service.handle({
        authorization: options.webhookAuthorization,
        now,
        payload,
        rawBody,
        signature: signature(),
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(entitlements.syncByAppUserIds).not.toHaveBeenCalled();
  });

  it('rejects a forged static authorization header before persistence', async () => {
    const { inboxModel, service } = makeService();

    await expect(
      service.handle({
        authorization: 'Bearer forged',
        now,
        payload,
        rawBody,
        signature: signature(),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(inboxModel.create).not.toHaveBeenCalled();
  });

  it('rejects a forged HMAC signature as unauthorized before persistence', async () => {
    const { inboxModel, service } = makeService();

    await expect(
      service.handle({
        authorization: options.webhookAuthorization,
        now,
        payload,
        rawBody,
        signature: `t=${timestamp},v1=${'0'.repeat(64)}`,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(inboxModel.create).not.toHaveBeenCalled();
  });

  it('acknowledges an exact processed retry but rejects same-id/different-body', async () => {
    const exact = makeService({
      body_sha256: createHash('sha256').update(rawBody).digest('hex'),
      event_id: 'event-1',
      status: 'processed',
    });
    await expect(
      exact.service.handle({
        authorization: options.webhookAuthorization,
        now,
        payload,
        rawBody,
        signature: signature(),
      }),
    ).resolves.toEqual({
      duplicate: true,
      received: true,
      status: 'processed',
    });
    expect(exact.entitlements.syncByAppUserIds).not.toHaveBeenCalled();

    const conflict = makeService({
      body_sha256: 'a'.repeat(64),
      event_id: 'event-1',
      status: 'processed',
    });
    await expect(
      conflict.service.handle({
        authorization: options.webhookAuthorization,
        now,
        payload,
        rawBody,
        signature: signature(),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('billing ledger (#4069)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function handleValid(service: RevenueCatWebhookService) {
    return service.handle({
      authorization: options.webhookAuthorization,
      now,
      payload,
      rawBody,
      signature: signature(),
    });
  }

  it('given the ledger records the event > then it runs after the claim and the inbox is processed', async () => {
    const billingLedger = ledgerDouble('recorded');
    const { entitlements, inboxModel, service } = makeService(
      null,
      undefined,
      billingLedger,
    );

    await expect(handleValid(service)).resolves.toEqual({
      duplicate: false,
      received: true,
      status: 'processed',
    });
    expect(billingLedger.recordWebhookEvent).toHaveBeenCalledTimes(1);
    expect(billingLedger.recordWebhookEvent).toHaveBeenCalledWith(payload, now);
    expect(
      billingLedger.recordWebhookEvent.mock.invocationCallOrder[0],
    ).toBeGreaterThan(inboxModel.findOneAndUpdate.mock.invocationCallOrder[0]);
    expect(entitlements.syncByAppUserIds).toHaveBeenCalledTimes(1);
    expect(inboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ event_id: 'event-1' }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'processed' }),
      }),
    );
  });

  it.each(['disabled', 'ignored', 'duplicate'])(
    'given the ledger answers %s > then the same as recorded',
    async (outcome) => {
      const billingLedger = ledgerDouble(outcome);
      const { entitlements, inboxModel, service } = makeService(
        null,
        undefined,
        billingLedger,
      );

      await expect(handleValid(service)).resolves.toEqual({
        duplicate: false,
        received: true,
        status: 'processed',
      });
      expect(billingLedger.recordWebhookEvent).toHaveBeenCalledWith(
        payload,
        now,
      );
      expect(entitlements.syncByAppUserIds).toHaveBeenCalledTimes(1);
      expect(inboxModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ event_id: 'event-1' }),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'processed' }),
        }),
      );
    },
  );

  it.each(['failed', 'not_ready'])(
    'given the ledger answers %s > then the entitlement still syncs, the inbox is failed with LedgerWriteFailed, and it answers 503',
    async (outcome) => {
      const billingLedger = ledgerDouble(outcome);
      const { entitlements, inboxModel, service } = makeService(
        null,
        undefined,
        billingLedger,
      );

      await expect(handleValid(service)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(entitlements.syncByAppUserIds).toHaveBeenCalledTimes(1);
      expect(inboxModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ event_id: 'event-1' }),
        expect.objectContaining({
          $set: { failure_code: 'LedgerWriteFailed', status: 'failed' },
        }),
      );
    },
  );

  it('given the ledger throws > then the same as failed', async () => {
    const billingLedger = {
      recordWebhookEvent: jest
        .fn()
        .mockRejectedValue(new TypeError('ledger boom')),
    };
    const { entitlements, inboxModel, service } = makeService(
      null,
      undefined,
      billingLedger,
    );

    await expect(handleValid(service)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(entitlements.syncByAppUserIds).toHaveBeenCalledTimes(1);
    expect(inboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ event_id: 'event-1' }),
      expect.objectContaining({
        $set: { failure_code: 'LedgerWriteFailed', status: 'failed' },
      }),
    );
  });

  it('given a forged Authorization header > then the ledger is never called', async () => {
    const billingLedger = ledgerDouble('recorded');
    const { inboxModel, service } = makeService(null, undefined, billingLedger);

    await expect(
      service.handle({
        authorization: 'Bearer forged',
        now,
        payload,
        rawBody,
        signature: signature(),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(billingLedger.recordWebhookEvent).not.toHaveBeenCalled();
    expect(inboxModel.create).not.toHaveBeenCalled();
  });

  it("given the entitlement sync throws > then the inbox gets that error's code, not LedgerWriteFailed", async () => {
    const billingLedger = ledgerDouble('recorded');
    const { entitlements, inboxModel, service } = makeService(
      null,
      undefined,
      billingLedger,
    );
    const syncError = new TypeError('sync boom');
    entitlements.syncByAppUserIds.mockRejectedValue(syncError);

    await expect(handleValid(service)).rejects.toBe(syncError);
    expect(inboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ event_id: 'event-1' }),
      expect.objectContaining({
        $set: { failure_code: 'TypeError', status: 'failed' },
      }),
    );
    expect(inboxModel.updateOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ failure_code: 'LedgerWriteFailed' }),
      }),
    );
  });

  it.each(['failed', 'not_ready'])(
    'given the ledger answers %s > then the inbox is never marked processed, so RevenueCat retries into the ledger',
    async (outcome) => {
      const billingLedger = ledgerDouble(outcome);
      const { inboxModel, service } = makeService(
        null,
        undefined,
        billingLedger,
      );

      await expect(handleValid(service)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(inboxModel.updateOne).toHaveBeenCalledTimes(1);
      expect(inboxModel.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'processed' }),
        }),
      );
    },
  );

  it('given the ledger records the event > then the inbox is updated exactly once, to processed', async () => {
    const billingLedger = ledgerDouble('recorded');
    const { inboxModel, service } = makeService(null, undefined, billingLedger);

    await expect(handleValid(service)).resolves.toEqual({
      duplicate: false,
      received: true,
      status: 'processed',
    });
    expect(inboxModel.updateOne).toHaveBeenCalledTimes(1);
    expect(inboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ event_id: 'event-1' }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'processed' }),
      }),
    );
  });
});
