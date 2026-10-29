import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { GoGoPassBillingEventSchema } from './schemas/gogopass-billing-ledger.schema';

const READY = [
  {
    name: 'uniq_gogopass_billing_event_id',
    key: { event_id: 1 },
    unique: true,
  },
  {
    name: 'uniq_gogopass_billing_store_transaction_event',
    key: { store: 1, store_transaction_id: 1, event_type: 1 },
    unique: true,
  },
  {
    name: 'gogopass_billing_user_events',
    key: { user_id: 1, event_type: 1, observed_at: 1 },
    partialFilterExpression: { user_id: { $type: 'objectId' } },
  },
  {
    name: 'gogopass_billing_app_user',
    key: { app_user_id: 1 },
    partialFilterExpression: { app_user_id: { $type: 'string' } },
  },
];

const RENEWAL = {
  event: {
    id: 'evt-1',
    type: 'RENEWAL',
    app_user_id: 'rc-1',
    store: 'APP_STORE',
    transaction_id: 'tx-9',
    product_id: 'gogopass_monthly_thb_v2',
    price_in_purchased_currency: 49,
    currency: 'THB',
    period_type: 'NORMAL',
    environment: 'PRODUCTION',
    event_timestamp_ms: 1793404800000,
    purchased_at_ms: 1793404800000,
    expiration_at_ms: 1796083200000,
  },
};

const ENABLED = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const receivedAt = new Date('2026-10-29T10:00:00.000Z');

function setup() {
  const indexes = jest.fn().mockResolvedValue(READY);
  const create = jest.fn().mockResolvedValue({});
  const exec = jest.fn().mockResolvedValue([]);
  const lean = jest.fn(() => ({ exec }));
  const limit = jest.fn(() => ({ lean }));
  const select = jest.fn(() => ({ limit }));
  const find = jest.fn(() => ({ select }));
  const ledgerModel = { create, collection: { indexes } };
  const service = new GoGoPassBillingLedgerService(
    ledgerModel as never,
    { find } as never,
  );
  return { service, indexes, create, find, exec };
}

describe('GoGoPassBillingLedgerService', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('given the switch is not exactly 1 > then nothing is read or written', async () => {
    for (const env of [
      {},
      { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' },
      { GOGOPASS_BILLING_LEDGER_ENABLED: 'yes' },
      { GOGOPASS_BILLING_LEDGER_ENABLED: ' 1' },
    ]) {
      const { service, indexes, create, find } = setup();
      await expect(
        service.recordWebhookEvent(RENEWAL, receivedAt, env),
      ).resolves.toBe('disabled');
      expect(indexes).not.toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    }
  });

  it('given a malformed or unsupported event > then it is ignored', async () => {
    const { service } = setup();
    await expect(
      service.recordWebhookEvent({}, receivedAt, ENABLED),
    ).resolves.toBe('ignored');
    await expect(
      service.recordWebhookEvent(
        { event: { id: 'e', type: 'TEST' } },
        receivedAt,
        ENABLED,
      ),
    ).resolves.toBe('ignored');
  });

  it('given the indexes are missing > then it records nothing and names the migration', async () => {
    const { service, indexes, create } = setup();
    indexes.mockResolvedValue([]);
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('not_ready');
    expect(create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      'migrate:gogopass-billing-ledger',
    );

    indexes.mockRejectedValue({ code: 26 });
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('not_ready');
    expect(create).not.toHaveBeenCalled();
  });

  it('given exactly one account holds the app user id > then it records the row with the member link', async () => {
    const { service, create, find, exec } = setup();
    const userId = new Types.ObjectId();
    exec.mockResolvedValue([{ _id: userId, revenuecat_app_user_id: 'rc-1' }]);

    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('recorded');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        event_id: 'evt-1',
        event_type: 'renewal',
        price_minor: 4900,
        currency: 'THB',
        store: 'app_store',
        store_transaction_id: 'tx-9',
        provider: 'revenuecat',
        verification: 'reported',
        app_user_id: 'rc-1',
      }),
    );
    const row = create.mock.calls[0][0];
    expect(row.user_id).toBeInstanceOf(Types.ObjectId);
    expect(row.user_id.toHexString()).toBe(userId.toHexString());
    expect(find).toHaveBeenCalledWith({
      revenuecat_app_user_id: { $in: ['rc-1'] },
    });
  });

  it('given two accounts or none > then it records the row without a member link', async () => {
    const twoAccounts = [
      { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-1' },
      { _id: new Types.ObjectId(), revenuecat_app_user_id: 'rc-1' },
    ];
    for (const users of [twoAccounts, []]) {
      const { service, create, exec } = setup();
      exec.mockResolvedValue(users);
      await expect(
        service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
      ).resolves.toBe('recorded');
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0]).not.toHaveProperty('user_id');
    }
  });

  it('given a redelivery (duplicate key) > then it returns duplicate', async () => {
    const { service, create } = setup();
    create.mockRejectedValue({ code: 11000 });
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('duplicate');
  });

  it('given any other write error > then it returns failed and logs only the event type and error class', async () => {
    const { service, create } = setup();
    create.mockRejectedValue(
      Object.assign(new TypeError('tx-9 rc-1 boom'), {}),
    );
    await expect(
      service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED),
    ).resolves.toBe('failed');
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('renewal');
    expect(line).toContain('TypeError');
    expect(line).not.toContain('tx-9');
    expect(line).not.toContain('rc-1');
    expect(line).not.toContain('boom');
  });

  it('given ready indexes > then readiness is cached for five minutes, and a missing answer is not', async () => {
    const ready = setup();
    await ready.service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED);
    await ready.service.recordWebhookEvent(
      RENEWAL,
      new Date(receivedAt.getTime() + 60_000),
      ENABLED,
    );
    expect(ready.indexes).toHaveBeenCalledTimes(1);

    const missing = setup();
    missing.indexes.mockResolvedValue([]);
    await missing.service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED);
    await missing.service.recordWebhookEvent(RENEWAL, receivedAt, ENABLED);
    expect(missing.indexes).toHaveBeenCalledTimes(2);
  });
});

describe('GoGoPassBillingEventSchema', () => {
  it('keeps the member link as a real ObjectId path, not Mixed (#2867)', () => {
    expect(GoGoPassBillingEventSchema.path('user_id').instance).toBe(
      'ObjectId',
    );
    expect(GoGoPassBillingEventSchema.indexes()).toContainEqual([
      { event_id: 1 },
      expect.objectContaining({
        name: 'uniq_gogopass_billing_event_id',
        unique: true,
      }),
    ]);
  });
});
