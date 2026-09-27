import { Types } from 'mongoose';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import type { GoGoPassBillingLedgerOptions } from './gogopass-billing-ledger.options';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';

const receivedAt = new Date('2026-09-27T05:00:00.000Z');
const appUserId = '11111111-2222-4333-8444-555555555555';

const renewal = {
  event: {
    id: 'evt-1',
    type: 'RENEWAL',
    app_user_id: appUserId,
    environment: 'PRODUCTION',
    store: 'APP_STORE',
    product_id: 'gogopass_monthly_thb_v2',
    transaction_id: '2000000123456789',
    original_transaction_id: '2000000000000001',
    price_in_purchased_currency: 49,
    currency: 'THB',
    expiration_at_ms: Date.parse('2026-10-27T04:58:00.000Z'),
    event_timestamp_ms: Date.parse('2026-09-27T04:59:00.000Z'),
  },
};

function readyIndexes() {
  return [
    { key: { _id: 1 }, name: '_id_' },
    ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((required) => ({
      key: { ...required.key },
      name: required.name,
      ...(required.unique ? { unique: true } : {}),
      ...(required.partialFilterExpression
        ? { partialFilterExpression: { ...required.partialFilterExpression } }
        : {}),
    })),
  ];
}

function makeService(
  options: Partial<GoGoPassBillingLedgerOptions> = {},
  users: Array<Record<string, unknown>> = [],
  refundCounts: { refunds: number; reversals?: number } = { refunds: 0 },
) {
  // The trial policy's refund count reads the ledger through the connection.
  const refundLedger = {
    countDocuments: jest.fn(async (filter: { event_type: string }) =>
      filter.event_type === 'refund'
        ? refundCounts.refunds
        : (refundCounts.reversals ?? 0),
    ),
  };
  const ledgerModel = {
    collection: { indexes: jest.fn().mockResolvedValue(readyIndexes()) },
    create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
    db: { collection: jest.fn(() => refundLedger) },
  };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const userQuery = {
    exec: jest.fn().mockResolvedValue(users),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
  };
  userQuery.lean.mockReturnValue(userQuery);
  userQuery.limit.mockReturnValue(userQuery);
  userQuery.select.mockReturnValue(userQuery);
  const userModel = { find: jest.fn().mockReturnValue(userQuery) };
  const service = new GoGoPassBillingLedgerService(
    ledgerModel as never,
    userModel as never,
    { ledgerMode: 'shadow', reconciliationEnabled: false, ...options },
    opsAlerts as never,
  );
  return { ledgerModel, opsAlerts, refundLedger, service, userModel };
}

describe('GoGoPassBillingLedgerService', () => {
  it('does nothing while the ledger flag is off', async () => {
    const { ledgerModel, service, userModel } = makeService({
      ledgerMode: 'off',
    });

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'disabled',
    );
    expect(ledgerModel.collection.indexes).not.toHaveBeenCalled();
    expect(ledgerModel.create).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
  });

  it('records a verified renewal once, in satang, linked to the matched member', async () => {
    const userId = new Types.ObjectId();
    const { ledgerModel, service, userModel } = makeService({}, [
      { _id: userId, revenuecat_app_user_id: appUserId },
    ]);

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'recorded',
    );

    expect(userModel.find).toHaveBeenCalledWith({
      // Restates the partial index filter so the lookup is indexed.
      revenuecat_app_user_id: { $gt: '', $in: [appUserId], $type: 'string' },
    });
    expect(ledgerModel.create).toHaveBeenCalledTimes(1);
    expect(ledgerModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        app_user_id: appUserId,
        currency: 'THB',
        event_id: 'evt-1',
        event_type: 'renewal',
        price_minor: 4_900,
        store: 'app_store',
        store_transaction_id: '2000000123456789',
        user_id: userId,
        verification: 'reported',
      }),
    );
  });

  it('treats a unique-key collision as the same event already recorded', async () => {
    const { ledgerModel, service } = makeService();
    ledgerModel.create.mockRejectedValueOnce(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'duplicate',
    );
  });

  it('leaves the member link empty when the app user id matches nobody or more than one account', async () => {
    const { ledgerModel, service } = makeService({}, [
      { _id: new Types.ObjectId(), revenuecat_app_user_id: appUserId },
      { _id: new Types.ObjectId(), revenuecat_app_user_id: 'other' },
    ]);

    await service.recordWebhookEvent(renewal, receivedAt);

    const row = ledgerModel.create.mock.calls[0][0];
    expect(row).not.toHaveProperty('user_id');
    expect(row.app_user_id).toBe(appUserId);
  });

  it('refuses to write while the unique ledger index is missing, so idempotency is never unguarded', async () => {
    const { ledgerModel, service } = makeService();
    ledgerModel.collection.indexes.mockResolvedValue(
      readyIndexes().filter(
        (index) =>
          index.name !== 'uniq_gogopass_billing_store_transaction_event',
      ),
    );

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'not_ready',
    );
    expect(ledgerModel.create).not.toHaveBeenCalled();
  });

  it('treats a missing collection as not ready', async () => {
    const { ledgerModel, service } = makeService();
    ledgerModel.collection.indexes.mockRejectedValue(
      Object.assign(new Error('ns does not exist'), {
        code: 26,
        codeName: 'NamespaceNotFound',
      }),
    );

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'not_ready',
    );
  });

  it('re-checks index readiness after a not-ready answer but caches a ready one', async () => {
    const { ledgerModel, service } = makeService();
    ledgerModel.collection.indexes.mockResolvedValueOnce([]);

    await service.recordWebhookEvent(renewal, receivedAt);
    await service.recordWebhookEvent(renewal, receivedAt);
    await service.recordWebhookEvent(renewal, receivedAt);

    expect(ledgerModel.collection.indexes).toHaveBeenCalledTimes(2);
    expect(ledgerModel.create).toHaveBeenCalledTimes(2);
  });

  it('skips events that move no money without touching storage', async () => {
    const { ledgerModel, service } = makeService();

    await expect(
      service.recordWebhookEvent(
        { event: { id: 'evt-test', type: 'TEST', app_user_id: appUserId } },
        receivedAt,
      ),
    ).resolves.toBe('ignored');
    expect(ledgerModel.create).not.toHaveBeenCalled();
  });

  it('never throws and never logs the payload when storage fails', async () => {
    const { ledgerModel, service } = makeService();
    ledgerModel.create.mockRejectedValue(
      new Error(`write failed for ${appUserId} member@example.com`),
    );
    const warn = jest
      .spyOn(
        (service as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'failed',
    );
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(appUserId);
    expect(logged).not.toContain('member@example.com');
    expect(logged).not.toContain('2000000123456789');
  });

  it('never throws when the member lookup fails', async () => {
    const { service, userModel } = makeService();
    userModel.find.mockImplementation(() => {
      throw new Error('lookup exploded');
    });

    await expect(service.recordWebhookEvent(renewal, receivedAt)).resolves.toBe(
      'failed',
    );
  });

  /*
   * Owner rule: 2+ refunds = no future trial benefits + ops review. The
   * second net refund on the ledger sends one ops alert per account; the
   * ops-alert ledger's occurrence key makes it once ever, so a redelivered
   * webhook or a third refund re-checks safely without a second email.
   */
  describe('refund review alert (2+ refunds)', () => {
    const userId = new Types.ObjectId('65f0c0ffee1234567890abcd');
    const member = [{ _id: userId, revenuecat_app_user_id: appUserId }];
    const refund = {
      event: {
        ...renewal.event,
        id: 'evt-refund-2',
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
        transaction_id: '2000000999999999',
        price_in_purchased_currency: -49,
      },
    };

    it('given the second net refund > then one review alert with the count and the internal member id only', async () => {
      const { opsAlerts, refundLedger, service } = makeService({}, member, {
        refunds: 2,
      });

      await expect(
        service.recordWebhookEvent(refund, receivedAt),
      ).resolves.toBe('recorded');

      expect(refundLedger.countDocuments).toHaveBeenCalledWith(
        {
          event_type: 'refund',
          user_id: { $eq: userId, $type: 'objectId' },
        },
        {},
      );
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.gogopass.refund_abuse_review',
        occurrenceId: `refund_review:${userId.toHexString()}`,
        vars: {
          count: '2',
          occurredAt: receivedAt.toISOString(),
          reference: userId.toHexString(),
          userRef: userId.toHexString().slice(-6),
        },
      });
      const sent = JSON.stringify(opsAlerts.dispatch.mock.calls);
      expect(sent).not.toContain(appUserId);
      expect(sent).not.toContain('2000000999999999');
    });

    it('given the first refund, or a second one reversed > then no alert', async () => {
      for (const counts of [{ refunds: 1 }, { refunds: 2, reversals: 1 }]) {
        const { opsAlerts, service } = makeService({}, member, counts);

        await expect(
          service.recordWebhookEvent(refund, receivedAt),
        ).resolves.toBe('recorded');
        expect(opsAlerts.dispatch).not.toHaveBeenCalled();
      }
    });

    it('given a redelivered refund (duplicate row) > then it re-checks with the same occurrence, so a crash between write and alert still alerts once', async () => {
      const { ledgerModel, opsAlerts, service } = makeService({}, member, {
        refunds: 3,
      });
      ledgerModel.create.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(
        service.recordWebhookEvent(refund, receivedAt),
      ).resolves.toBe('duplicate');
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          occurrenceId: `refund_review:${userId.toHexString()}`,
          vars: expect.objectContaining({ count: '3' }),
        }),
      );
    });

    it('given a renewal, or a refund linked to no member > then refunds are not counted', async () => {
      const renewalCase = makeService({}, member, { refunds: 5 });
      await renewalCase.service.recordWebhookEvent(renewal, receivedAt);
      expect(renewalCase.refundLedger.countDocuments).not.toHaveBeenCalled();
      expect(renewalCase.opsAlerts.dispatch).not.toHaveBeenCalled();

      const orphan = makeService({}, [], { refunds: 5 });
      await orphan.service.recordWebhookEvent(refund, receivedAt);
      expect(orphan.refundLedger.countDocuments).not.toHaveBeenCalled();
      expect(orphan.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('given the count or the alert fails > then the ledger outcome stands and nothing is thrown or logged with ids', async () => {
      const counting = makeService({}, member, { refunds: 2 });
      counting.refundLedger.countDocuments.mockRejectedValue(
        new Error(`count failed for ${appUserId}`),
      );
      const warn = jest
        .spyOn(
          (counting.service as unknown as { logger: { warn: () => void } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);
      await expect(
        counting.service.recordWebhookEvent(refund, receivedAt),
      ).resolves.toBe('recorded');
      expect(JSON.stringify(warn.mock.calls)).not.toContain(appUserId);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        userId.toHexString(),
      );

      const alerting = makeService({}, member, { refunds: 2 });
      alerting.opsAlerts.dispatch.mockRejectedValue(new Error('mail down'));
      await expect(
        alerting.service.recordWebhookEvent(refund, receivedAt),
      ).resolves.toBe('recorded');
    });
  });
});
