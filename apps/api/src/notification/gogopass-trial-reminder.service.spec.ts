import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import { GoGoPassTrialReminderService } from './gogopass-trial-reminder.service';
import type { NotificationService } from './notification.service';
import { NotificationDeliveryVarsSchema } from './schemas/notification-delivery.schema';

const HOUR = 60 * 60 * 1000;

// 10:00 Bangkok, 27 Oct 2026.
const NOW = new Date('2026-10-27T03:00:00.000Z');
const TRIAL_ENDS = new Date('2026-10-30T03:00:00.000Z');
const ENABLED_ENV = { GOGOPASS_TRIAL_REMINDER_ENABLED: 'true' };

const OPTIONS = {
  acceptedEnvironment: 'production',
  enabled: true,
  entitlementId: 'gogopass',
  productIds: ['gogopass_monthly_thb_v2', 'gogopass_annual_thb_v2'],
} as unknown as RevenueCatOptions;

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function trialRow(overrides: Record<string, unknown> = {}): Row {
  const userId = new Types.ObjectId();
  return {
    _id: new Types.ObjectId(),
    user_id: userId,
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly_thb_v2',
    provider_environment: 'production',
    provider_period_type: 'trial',
    provider_store: 'play_store',
    will_renew: true,
    end_date: TRIAL_ENDS,
    original_purchase_at: new Date('2026-09-30T03:00:00.000Z'),
    last_verified_at: new Date(NOW.getTime() - HOUR),
    ...overrides,
  };
}

function chain(result: unknown) {
  const query = {
    select: jest.fn(() => query),
    sort: jest.fn(() => query),
    limit: jest.fn(() => query),
    lean: jest.fn(() => query),
    exec: jest.fn(() =>
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result),
    ),
  };
  return query;
}

function harness(options: {
  pages?: Row[][];
  existingKeys?: string[];
  revenueCat?: Partial<RevenueCatOptions>;
  membershipError?: Error;
}) {
  const pages = [...(options.pages ?? [])];
  const membershipModel = {
    find: jest.fn(() => chain(options.membershipError ?? pages.shift() ?? [])),
  };
  const deliveryModel = {
    find: jest.fn((filter: { idempotency_key: { $in: string[] } }) =>
      chain(
        filter.idempotency_key.$in
          .filter((key) => options.existingKeys?.includes(key))
          .map((key) => ({ idempotency_key: key })),
      ),
    ),
  };
  const notifications = {
    dispatch: jest.fn().mockResolvedValue({ status: 'skipped_channel' }),
  };
  const service = new GoGoPassTrialReminderService(
    membershipModel as never,
    deliveryModel as never,
    notifications as unknown as NotificationService,
    { ...OPTIONS, ...options.revenueCat } as RevenueCatOptions,
  );
  return { service, membershipModel, deliveryModel, notifications };
}

describe('GoGoPassTrialReminderService', () => {
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.CRON_ENABLED;
  });

  it('given the flag is unset > then it reads nothing and sends nothing (default OFF)', async () => {
    const h = harness({ pages: [[trialRow()]] });

    await expect(h.service.runReminders(NOW, {})).resolves.toEqual({
      skipped: 'disabled',
    });
    expect(h.membershipModel.find).not.toHaveBeenCalled();
    expect(h.notifications.dispatch).not.toHaveBeenCalled();
  });

  it('given RevenueCat entitlements are off > then membership rows are not trusted and nothing is sent', async () => {
    const h = harness({
      pages: [[trialRow()]],
      revenueCat: { enabled: false },
    });

    await expect(h.service.runReminders(NOW, ENABLED_ENV)).resolves.toEqual({
      skipped: 'disabled',
    });
    expect(h.membershipModel.find).not.toHaveBeenCalled();
  });

  it('given quiet hours in Bangkok > then no member is pushed at night', async () => {
    const h = harness({ pages: [[trialRow()]] });

    await expect(
      h.service.runReminders(new Date('2026-10-26T20:00:00.000Z'), ENABLED_ENV),
    ).resolves.toEqual({ skipped: 'quiet_hours' });
    expect(h.membershipModel.find).not.toHaveBeenCalled();
  });

  it('given a renewing trial in the window > then it dispatches the push + in-app reminder once', async () => {
    const row = trialRow();
    const h = harness({ pages: [[row]] });

    const receipt = await h.service.runReminders(NOW, ENABLED_ENV);

    const userId = String(row.user_id);
    const occurrenceId = `gogopass-trial:${userId}:${new Date(
      '2026-09-30T03:00:00.000Z',
    ).getTime()}`;
    expect(h.notifications.dispatch).toHaveBeenCalledTimes(1);
    expect(h.notifications.dispatch).toHaveBeenCalledWith({
      userId,
      event: 'gogopass.trial_ending',
      occurrenceId,
      vars: { endsAt: TRIAL_ENDS.toISOString(), store: 'play_store' },
    });
    // The already-reminded check reads the member's in-app Activity row: the
    // one channel that is written whatever the member's push consent says.
    expect(h.deliveryModel.find).toHaveBeenCalledWith({
      idempotency_key: {
        $in: [`gogopass.trial_ending:in_app:${occurrenceId}`],
      },
    });
    expect(receipt).toEqual({
      alreadyReminded: 0,
      dispatched: 1,
      eligible: 1,
      failed: 0,
      scanned: 1,
      skipped: {},
    });
  });

  it('given the query > then it pre-filters to renewing trials of the honoured product in the window', async () => {
    const h = harness({ pages: [[]] });

    await h.service.runReminders(NOW, ENABLED_ENV);

    expect(h.membershipModel.find).toHaveBeenCalledWith({
      source: 'revenuecat',
      status: 'active',
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_product_id: {
        $in: ['gogopass_monthly_thb_v2', 'gogopass_annual_thb_v2'],
      },
      provider_period_type: 'trial',
      will_renew: true,
      end_date: {
        $gt: new Date('2026-10-28T03:00:00.000Z'),
        $lt: new Date('2026-10-30T17:00:00.000Z'),
      },
    });
  });

  it('given a trial already reminded on an earlier tick > then it is not dispatched again', async () => {
    const row = trialRow();
    const occurrenceId = `gogopass-trial:${String(row.user_id)}:${new Date(
      '2026-09-30T03:00:00.000Z',
    ).getTime()}`;
    const h = harness({
      pages: [[row]],
      existingKeys: [`gogopass.trial_ending:in_app:${occurrenceId}`],
    });

    const receipt = await h.service.runReminders(NOW, ENABLED_ENV);

    expect(h.notifications.dispatch).not.toHaveBeenCalled();
    expect(receipt).toMatchObject({
      alreadyReminded: 1,
      dispatched: 0,
      eligible: 1,
    });
  });

  it('given rows the pre-filter let through that are not eligible > then the exact policy still refuses them', async () => {
    // Defence in depth: if the query ever ignored a field (for example a
    // strictQuery change stripping an undeclared path), the policy re-checks
    // every row before anything is sent.
    const h = harness({
      pages: [
        [
          trialRow({ provider_period_type: 'normal' }),
          trialRow({ will_renew: false }),
          trialRow({ last_verified_at: new Date(NOW.getTime() - 30 * HOUR) }),
        ],
      ],
    });

    const receipt = await h.service.runReminders(NOW, ENABLED_ENV);

    expect(h.notifications.dispatch).not.toHaveBeenCalled();
    expect(h.deliveryModel.find).not.toHaveBeenCalled();
    expect(receipt).toMatchObject({
      dispatched: 0,
      eligible: 0,
      scanned: 3,
      skipped: {
        not_trial: 1,
        stale_verification: 1,
        will_not_renew: 1,
      },
    });
  });

  it('given more candidates than one page > then it keeps paging by _id so later trials are not starved', async () => {
    const firstPage = Array.from({ length: 200 }, () => trialRow());
    const secondPage = [trialRow()];
    const h = harness({ pages: [firstPage, secondPage] });

    const receipt = await h.service.runReminders(NOW, ENABLED_ENV);

    expect(h.membershipModel.find).toHaveBeenCalledTimes(2);
    const secondFilter = (
      h.membershipModel.find.mock.calls[1] as unknown as [
        Record<string, unknown>,
      ]
    )[0];
    expect(secondFilter._id).toEqual({ $gt: firstPage[199]._id });
    expect(receipt).toMatchObject({ scanned: 201, dispatched: 201 });
  });

  it('given one dispatch rejects unexpectedly > then the rest of the batch still runs', async () => {
    const h = harness({ pages: [[trialRow(), trialRow()]] });
    h.notifications.dispatch
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ status: 'sent' });

    const receipt = await h.service.runReminders(NOW, ENABLED_ENV);

    expect(h.notifications.dispatch).toHaveBeenCalledTimes(2);
    expect(receipt).toMatchObject({ dispatched: 1, failed: 1 });
  });

  it('given a run already in progress > then a second tick does not overlap it', async () => {
    let release: (rows: Row[]) => void = () => undefined;
    const h = harness({});
    h.membershipModel.find.mockImplementationOnce(() => {
      const query = chain([]);
      query.exec = jest.fn(
        () =>
          new Promise<Row[]>((resolve) => {
            release = resolve;
          }),
      );
      return query;
    });

    const first = h.service.runReminders(NOW, ENABLED_ENV);
    await expect(h.service.runReminders(NOW, ENABLED_ENV)).resolves.toEqual({
      skipped: 'already_running',
    });
    release([]);
    await expect(first).resolves.toMatchObject({ scanned: 0 });
  });

  it('given the log line > then it carries counts only, never a member id', async () => {
    const row = trialRow();
    const h = harness({ pages: [[row]] });

    await h.service.runReminders(NOW, ENABLED_ENV);

    const logged = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('gogopass_trial_reminder');
    expect(logged).not.toContain(String(row.user_id));
    expect(logged).not.toContain(String(row._id));
  });

  it('given the delivery vars schema > then it keeps endsAt and store, so the Activity row re-renders the date and store', () => {
    // Mongoose strips undeclared subdocument fields; without these paths the
    // in-app row would lose the date the member is being reminded about.
    expect(NotificationDeliveryVarsSchema.path('endsAt')).toBeDefined();
    expect(NotificationDeliveryVarsSchema.path('store')).toBeDefined();
  });

  describe('schedule', () => {
    it('given CRON_ENABLED=false > then this stack does not own the job', async () => {
      process.env.CRON_ENABLED = 'false';
      const h = harness({ pages: [[trialRow()]] });
      const run = jest.spyOn(h.service, 'runReminders');

      await expect(h.service.remindOnSchedule()).resolves.toBeUndefined();
      expect(run).not.toHaveBeenCalled();
    });

    it('given the read fails > then the scheduled job logs the error class and does not throw', async () => {
      const h = harness({ membershipError: new Error('mongo down') });
      jest
        .spyOn(h.service, 'runReminders')
        .mockRejectedValueOnce(new TypeError('mongo down'));

      await expect(h.service.remindOnSchedule()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith(
        'GoGoPass trial reminder failed: TypeError',
      );
    });
  });
});
