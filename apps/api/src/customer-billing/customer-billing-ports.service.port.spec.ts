import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { CustomerBillingAccountPort } from './customer-billing-account.port';
import { CustomerBillingService } from './customer-billing.service';
import type {
  CustomerBillingOptions,
  CustomerBillingProvider,
} from './customer-billing.types';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import type { GoGoPassBillingLedgerPort } from './gogopass-billing-ledger.port';
import { parseRevenueCatBillingEvent } from './gogopass-billing-ledger.event';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import type { GoGoPassBillingMemberDataPort } from './gogopass-billing-member-data.port';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import { GOGOPASS_REQUIRED_INDEXES } from './gogopass-index.contract';
import type { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';

/**
 * #6404 Part 1b: the four services on stub ports, in CI. Each branch that
 * reads a named port result (`'missing'`, `'duplicate'`, a null member id, a
 * null account) and each catch of a store failure has its own test here, so a
 * service that stops reading one, or swallows a failure, fails a named test
 * without a database. The recorded specs pin the same answers on MongoDB.
 */
const HEX = '6404c0b10b00000000000001';
const RC = '6404abcd-0000-4000-8000-0000000000b1';
const NOT_READY =
  'Membership storage is not ready. Run the controlled GoGoPass index migration before enabling billing.';

/** What the store lists once every required index of a collection is in place. */
const listed = (collection: string) =>
  [...GOGOPASS_REQUIRED_INDEXES, ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES]
    .filter((required) => required.collection === collection)
    .map((required) => ({
      name: required.name,
      key: { ...required.key },
      ...(required.unique ? { unique: true } : {}),
      ...(required.partialFilterExpression
        ? { partialFilterExpression: { ...required.partialFilterExpression } }
        : {}),
    }));

describe('GoGoPassIndexReadinessService on its port (#6404 Part 1b)', () => {
  const ORDER = [
    'users',
    'memberships',
    'gogopass_enrollment_permits',
    'revenuecat_webhook_inbox',
    'gogopass_benefit_redemptions',
  ];
  const portWith = (
    answer: (collection: string) => Promise<unknown>,
  ): { port: GoGoPassIndexReadinessPort; asked: string[] } => {
    const asked: string[] = [];
    return {
      asked,
      port: {
        listIndexes: (collection: string) => {
          asked.push(collection);
          return answer(collection);
        },
      } as GoGoPassIndexReadinessPort,
    };
  };

  it('resolves when every collection lists its required indexes, asking each collection once in order', async () => {
    const { port, asked } = portWith(async (c) => listed(c));
    await expect(
      new GoGoPassIndexReadinessService(port).assertReady(),
    ).resolves.toBeUndefined();
    expect(asked).toStrictEqual(ORDER);
  });

  it("answers 503 for a collection that is 'missing', and asks no later collection", async () => {
    const { port, asked } = portWith(async (c) =>
      c === 'gogopass_enrollment_permits' ? 'missing' : listed(c),
    );
    await expect(
      new GoGoPassIndexReadinessService(port).assertReady(),
    ).rejects.toStrictEqual(new ServiceUnavailableException(NOT_READY));
    expect(asked).toStrictEqual(ORDER.slice(0, 3));
  });

  it('answers the same 503 when a listing rejects, and asks no later collection', async () => {
    const { port, asked } = portWith(async (c) => {
      if (c === 'memberships') throw new Error('socket closed');
      return listed(c);
    });
    await expect(
      new GoGoPassIndexReadinessService(port).assertReady(),
    ).rejects.toStrictEqual(new ServiceUnavailableException(NOT_READY));
    expect(asked).toStrictEqual(ORDER.slice(0, 2));
  });

  it('answers 503 when one required index is missing from a listing', async () => {
    const { port, asked } = portWith(async (c) =>
      c === 'revenuecat_webhook_inbox' ? [] : listed(c),
    );
    await expect(
      new GoGoPassIndexReadinessService(port).assertReady(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(asked).toStrictEqual(ORDER.slice(0, 4));
  });
});

describe('GoGoPassBillingLedgerService on its port (#6404 Part 1b)', () => {
  const ENABLED = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
  const receivedAt = new Date('2026-10-29T10:00:00.000Z');
  const renewal = (appUserId = RC) => ({
    event: {
      id: 'evt-port-1',
      type: 'RENEWAL',
      app_user_id: appUserId,
      store: 'APP_STORE',
      transaction_id: 'tx-port-1',
      product_id: 'gogopass_monthly_thb_v2',
      price_in_purchased_currency: 49,
      currency: 'THB',
      period_type: 'NORMAL',
      environment: 'PRODUCTION',
      event_timestamp_ms: 1793404800000,
    },
  });

  function setup(
    port: Partial<Record<keyof GoGoPassBillingLedgerPort, jest.Mock>>,
  ) {
    const stub = {
      listLedgerIndexes: jest.fn(async () => listed('gogopass_billing_events')),
      findMembersByAppUserIds: jest.fn(async () => [
        { _id: HEX, revenuecat_app_user_id: RC },
      ]),
      insertEvent: jest.fn(async () => 'inserted'),
      ...port,
    };
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const service = new GoGoPassBillingLedgerService(
      stub as unknown as GoGoPassBillingLedgerPort,
    );
    return { stub, warn, service };
  }

  afterEach(() => jest.restoreAllMocks());

  it("answers 'recorded' for 'inserted', the row linked to the member by its id as text", async () => {
    const { stub, warn, service } = setup({});
    await expect(
      service.recordWebhookEvent(renewal(), receivedAt, ENABLED),
    ).resolves.toBe('recorded');
    expect(stub.insertEvent).toHaveBeenCalledTimes(1);
    const [row] = stub.insertEvent.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    // Main's object: the parsed row (whose own app_user_id keeps its place),
    // the member's RevenueCat id over it, then the member link last.
    const parsed = parseRevenueCatBillingEvent(renewal(), receivedAt);
    if (parsed.kind === 'ignored') throw new Error('the renewal parses');
    const expected = { ...parsed.row, app_user_id: RC, user_id: HEX };
    expect(row).toStrictEqual(expected);
    expect(Object.keys(row)).toStrictEqual(Object.keys(expected));
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers 'duplicate' for 'duplicate', with no warning", async () => {
    const { warn, service } = setup({
      insertEvent: jest.fn(async () => 'duplicate'),
    });
    await expect(
      service.recordWebhookEvent(renewal(), receivedAt, ENABLED),
    ).resolves.toBe('duplicate');
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers 'not_ready' with its warning for a 'missing' ledger, reads no member, writes nothing and keeps no cache", async () => {
    const { stub, warn, service } = setup({
      listLedgerIndexes: jest.fn(async () => 'missing'),
    });
    for (let i = 0; i < 2; i += 1) {
      await expect(
        service.recordWebhookEvent(renewal(), receivedAt, ENABLED),
      ).resolves.toBe('not_ready');
    }
    expect(stub.listLedgerIndexes).toHaveBeenCalledTimes(2);
    expect(stub.findMembersByAppUserIds).not.toHaveBeenCalled();
    expect(stub.insertEvent).not.toHaveBeenCalled();
    expect(warn.mock.calls).toStrictEqual([
      [
        'GoGoPass billing ledger skipped renewal: its indexes are not in place. Run migrate:gogopass-billing-ledger.',
      ],
      [
        'GoGoPass billing ledger skipped renewal: its indexes are not in place. Run migrate:gogopass-billing-ledger.',
      ],
    ]);
  });

  it.each([
    ['the index read', 'listLedgerIndexes'],
    ['the member read', 'findMembersByAppUserIds'],
    ['the insert', 'insertEvent'],
  ] as const)(
    "answers 'failed' with a warning naming the error class when %s rejects",
    async (_name, method) => {
      const failure = Object.assign(new Error('secret detail'), {
        name: 'MongoServerError',
      });
      const { warn, service } = setup({
        [method]: jest.fn(async () => {
          throw failure;
        }),
      });
      await expect(
        service.recordWebhookEvent(renewal(), receivedAt, ENABLED),
      ).resolves.toBe('failed');
      expect(warn.mock.calls).toStrictEqual([
        ['GoGoPass billing ledger write failed for renewal: MongoServerError'],
      ]);
    },
  );

  it('links nobody when the one member has a null id, and keeps the event own app user id', async () => {
    const { stub, service } = setup({
      findMembersByAppUserIds: jest.fn(async () => [
        { _id: null, revenuecat_app_user_id: RC },
      ]),
    });
    await service.recordWebhookEvent(
      renewal('$RCAnonymousID:synthetic'),
      receivedAt,
      ENABLED,
    );
    const [row] = stub.insertEvent.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(row.app_user_id).toBe('$RCAnonymousID:synthetic');
    expect(row).not.toHaveProperty('user_id');
  });

  it("keeps the member's own id but no link while the account is pending deletion", async () => {
    const { stub, service } = setup({
      findMembersByAppUserIds: jest.fn(async () => [
        {
          _id: HEX,
          revenuecat_app_user_id: RC,
          deletion_requested_at: new Date('2026-10-28T00:00:00.000Z'),
        },
      ]),
    });
    await service.recordWebhookEvent(
      renewal('$RCAnonymousID:synthetic'),
      receivedAt,
      ENABLED,
    );
    const [row] = stub.insertEvent.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(row.app_user_id).toBe(RC);
    expect(row).not.toHaveProperty('user_id');
  });

  it('reuses a ready answer for five minutes less a millisecond, and asks again at five minutes', async () => {
    const { stub, service } = setup({});
    await service.recordWebhookEvent(renewal(), receivedAt, ENABLED);
    await service.recordWebhookEvent(
      renewal(),
      new Date(receivedAt.getTime() + 299_999),
      ENABLED,
    );
    expect(stub.listLedgerIndexes).toHaveBeenCalledTimes(1);
    await service.recordWebhookEvent(
      renewal(),
      new Date(receivedAt.getTime() + 300_000),
      ENABLED,
    );
    expect(stub.listLedgerIndexes).toHaveBeenCalledTimes(2);
  });
});

describe('GoGoPassBillingMemberDataService on its port (#6404 Part 1b)', () => {
  const row = (n: number) => ({
    _id: `6404c0b10c0000000000000${n}`,
    event_type: 'renewal',
    observed_at: new Date(`2026-10-0${n}T00:00:00.000Z`),
    store: 'app_store',
  });
  function setup(account: Record<string, unknown> | null) {
    const stub = {
      findAccount: jest.fn(async () => account),
      memberRowsNewestFirst: jest.fn(async () => [row(2), row(1)]),
      countMemberRows: jest.fn(async () => 25),
      firstTrialRow: jest.fn(async () => ({
        _id: '6404c0b10c00000000000009',
        observed_at: new Date('2026-09-01T00:00:00.000Z'),
      })),
      memberRowsOldestFirst: jest.fn(async () => [row(1), row(2)]),
      memberActivityRows: jest.fn(async () => [row(2), row(1)]),
      countMemberActivityRows: jest.fn(async () => 2),
    };
    const service = new GoGoPassBillingMemberDataService(
      stub as unknown as GoGoPassBillingMemberDataPort,
    );
    return { stub, service };
  }

  it('reads the page with the account RevenueCat id as read and the page bounds turned into skip and limit', async () => {
    const { stub, service } = setup({ revenuecat_app_user_id: RC });
    const page = await service.pageForMember(new Types.ObjectId(HEX), 3, 10);
    const key = { userId: HEX, revenueCatAppUserId: RC };
    expect(stub.findAccount.mock.calls).toStrictEqual([[HEX]]);
    expect(stub.memberRowsNewestFirst.mock.calls).toStrictEqual([
      [key, 20, 10],
    ]);
    expect(stub.countMemberRows.mock.calls).toStrictEqual([[key]]);
    expect(stub.firstTrialRow.mock.calls).toStrictEqual([[key]]);
    expect(page.meta).toStrictEqual({
      total: 25,
      page: 3,
      limit: 10,
      totalPages: 3,
    });
    expect(page.trial).toStrictEqual({
      status: 'used',
      first_event_at: '2026-09-01T00:00:00.000Z',
    });
    expect(page.data.map((each) => each.id)).toStrictEqual([
      row(2)._id,
      row(1)._id,
    ]);
  });

  it.each([
    ['no account', null],
    [
      'an anonymized account',
      { anonymized_at: new Date('2026-11-01T00:00:00.000Z') },
    ],
  ])(
    'answers an empty page and no export for %s, reading nothing more',
    async (_name, account) => {
      const { stub, service } = setup(account);
      const page = await service.pageForMember(new Types.ObjectId(HEX), 1, 20);
      expect(page.data).toStrictEqual([]);
      expect(page.meta.total).toBe(0);
      await expect(service.gatherForUser(HEX)).resolves.toStrictEqual({
        goGoPassBilling: [],
      });
      expect(stub.memberRowsNewestFirst).not.toHaveBeenCalled();
      expect(stub.countMemberRows).not.toHaveBeenCalled();
      expect(stub.firstTrialRow).not.toHaveBeenCalled();
      expect(stub.memberRowsOldestFirst).not.toHaveBeenCalled();
      await expect(
        service.activityEventsForMember(new Types.ObjectId(HEX), {
          eventTypes: ['renewal'],
          limit: 20,
        }),
      ).resolves.toStrictEqual({ rows: [], total: 0 });
      expect(stub.memberActivityRows).not.toHaveBeenCalled();
      expect(stub.countMemberActivityRows).not.toHaveBeenCalled();
    },
  );

  it('reads nothing for no member and for an export id that is not an ObjectId', async () => {
    const { stub, service } = setup({ revenuecat_app_user_id: RC });
    await service.pageForMember(null, 1, 20);
    await service.gatherForUser('not-an-id');
    expect(stub.findAccount).not.toHaveBeenCalled();
  });

  it('exports the oldest-first rows with the account id as text', async () => {
    const { stub, service } = setup({ revenuecat_app_user_id: RC });
    await expect(
      service.gatherForUser(HEX.toUpperCase()),
    ).resolves.toStrictEqual({
      goGoPassBilling: [
        {
          eventType: 'renewal',
          occurredAt: row(1).observed_at,
          store: 'app_store',
        },
        {
          eventType: 'renewal',
          occurredAt: row(2).observed_at,
          store: 'app_store',
        },
      ],
    });
    expect(stub.memberRowsOldestFirst.mock.calls).toStrictEqual([
      [{ userId: HEX, revenueCatAppUserId: RC }],
    ]);
  });

  it('rejects with the store failure of any read', async () => {
    const down = new Error('store down');
    for (const method of [
      'findAccount',
      'memberRowsNewestFirst',
      'countMemberRows',
      'firstTrialRow',
    ] as const) {
      const { stub, service } = setup({ revenuecat_app_user_id: RC });
      stub[method].mockRejectedValueOnce(down);
      await expect(
        service.pageForMember(new Types.ObjectId(HEX), 1, 20),
      ).rejects.toBe(down);
    }
    const { stub, service } = setup({ revenuecat_app_user_id: RC });
    stub.memberRowsOldestFirst.mockRejectedValueOnce(down);
    await expect(service.gatherForUser(HEX)).rejects.toBe(down);
  });
});

describe('CustomerBillingService on its port (#6404 Part 1b)', () => {
  const options: CustomerBillingOptions = {
    enabled: true,
    frontendUrl: 'https://app.example.invalid',
    priceIds: { 'plus:month': 'price_synthetic_plus_month' },
  };
  function setup(findAccount: jest.Mock) {
    const provider = {
      createCheckoutSession: jest.fn(async () => ({
        url: 'https://checkout.example.invalid/session',
      })),
      createBillingPortalSession: jest.fn(async () => ({
        url: 'https://billing.example.invalid/session',
      })),
      getSubscriptionStatus: jest.fn(async () => ({
        enabled: true,
        status: 'active',
      })),
    } satisfies CustomerBillingProvider;
    const service = new CustomerBillingService(
      { findAccount } as unknown as CustomerBillingAccountPort,
      provider,
      options,
    );
    return { provider, service };
  }

  it('answers 401 User not found at both sites when the read rejects', async () => {
    const { service } = setup(jest.fn().mockRejectedValue(new Error('down')));
    await expect(service.getSubscriptionStatus(HEX)).rejects.toMatchObject({
      status: 401,
      message: 'User not found',
    });
    await expect(
      service.createCheckoutSession(HEX, { tier: 'plus', interval: 'month' }),
    ).rejects.toMatchObject({ status: 401, message: 'User not found' });
    await expect(
      service.createBillingPortalSession(HEX, {}),
    ).rejects.toMatchObject({
      status: 401,
      message: 'User not found',
    });
  });

  it('answers 401 User not found for the status, and 401 email required for checkout, when no member has the id', async () => {
    const { service } = setup(jest.fn().mockResolvedValue(null));
    await expect(service.getSubscriptionStatus(HEX)).rejects.toMatchObject({
      status: 401,
      message: 'User not found',
    });
    await expect(
      service.createCheckoutSession(HEX, { tier: 'plus', interval: 'month' }),
    ).rejects.toMatchObject({
      status: 401,
      message: 'User email is required for billing',
    });
  });

  it('hands the provider the stored id as text, and the given id when the row has none', async () => {
    const stored = setup(
      jest
        .fn()
        .mockResolvedValue({ _id: HEX, email: ' member@example.invalid ' }),
    );
    await stored.service.getSubscriptionStatus(HEX.toUpperCase());
    expect(stored.provider.getSubscriptionStatus).toHaveBeenCalledWith({
      customerEmail: 'member@example.invalid',
      userId: HEX,
    });
    const absent = setup(
      jest.fn().mockResolvedValue({ email: 'member@example.invalid' }),
    );
    await absent.service.getSubscriptionStatus('given-id');
    expect(absent.provider.getSubscriptionStatus).toHaveBeenCalledWith({
      customerEmail: 'member@example.invalid',
      userId: 'given-id',
    });
  });
});
