import { Logger } from '@nestjs/common';

import type {
  OpsAlertInput,
  OpsAlertResult,
} from 'src/ops-alert/ops-alert.service';

import { DailyCheckinCouponBudgetAlert } from './daily-checkin-coupon-budget-alert';

/**
 * D8 budget alert (owner decision 2026-09-27): more than 50 Daily Rewards
 * coupons issued in one Asia/Bangkok day raises one internal ops alert. The
 * count is the committed `withdraw_fee_coupons` rows themselves, so a crash
 * between the claim and the alert cannot lose a coupon from the tally, and
 * the ops-alert ledger (stubbed here with the same at-most-once fence) keeps
 * several API instances from alerting twice.
 */

const ENV = 'DAILY_CHECKIN_COUPON_DAILY_ALERT';
const EVENT = 'ops.rewards.daily_checkin_coupon_budget';

/** 2026-10-02 12:00 Bangkok. The day runs 2026-10-01T17:00Z..2026-10-02T17:00Z. */
const NOON = new Date('2026-10-02T05:00:00.000Z');
const DAY_START = new Date('2026-10-01T17:00:00.000Z');
const DAY_END = new Date('2026-10-02T17:00:00.000Z');

type CountFilter = {
  source: string;
  createdAt: { $gte: Date; $lt: Date };
};

/** Coupons issued per Bangkok day, keyed by the day's start instant. */
function couponStore() {
  const issuedByDayStart = new Map<number, number>();
  const countDocuments = jest.fn((filter: CountFilter) => ({
    exec: jest.fn(
      async () => issuedByDayStart.get(filter.createdAt.$gte.getTime()) ?? 0,
    ),
  }));
  return {
    model: { countDocuments },
    countDocuments,
    setIssued(dayStart: Date, count: number) {
      issuedByDayStart.set(dayStart.getTime(), count);
    },
  };
}

/** The OpsAlertService contract: never throws, at most one send per occurrence. */
function opsAlertFence() {
  const claimed = new Set<string>();
  const dispatch = jest.fn(
    async (input: OpsAlertInput): Promise<OpsAlertResult> => {
      const key = `${input.event}:email:${input.occurrenceId}`;
      if (claimed.has(key)) return { status: 'skipped_duplicate' };
      claimed.add(key);
      return { status: 'sent' };
    },
  );
  return {
    dispatch,
    service: { dispatch },
    sentCount: async () => {
      let sent = 0;
      for (const result of dispatch.mock.results) {
        if ((await result.value).status === 'sent') sent += 1;
      }
      return sent;
    },
  };
}

function build(
  store = couponStore(),
  alerts: { dispatch: jest.Mock } = opsAlertFence(),
) {
  const watcher = new DailyCheckinCouponBudgetAlert(
    store.model as never,
    alerts as never,
  );
  return { watcher, store, alerts };
}

function alertLogs(warn: jest.SpyInstance): string[] {
  return warn.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith('daily_checkin_coupon_daily_alert '));
}

describe('DailyCheckinCouponBudgetAlert (D8: more than N coupons in one Bangkok day)', () => {
  let saved: string | undefined;
  let warn: jest.SpyInstance;

  beforeAll(() => {
    saved = process.env[ENV];
  });

  beforeEach(() => {
    delete process.env[ENV];
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  afterAll(() => {
    if (saved === undefined) delete process.env[ENV];
    else process.env[ENV] = saved;
  });

  it('counts only system-issued coupons created inside the Bangkok day of the claim', async () => {
    const { watcher, store } = build();

    await watcher.recordIssued(NOON);

    expect(store.countDocuments).toHaveBeenCalledTimes(1);
    expect(store.countDocuments).toHaveBeenCalledWith({
      source: 'daily_checkin',
      createdAt: { $gte: DAY_START, $lt: DAY_END },
    });
  });

  it('puts 16:59:59.999Z and 17:00:00.000Z in different Bangkok days', async () => {
    const { watcher, store } = build();

    await watcher.recordIssued(new Date('2026-10-02T16:59:59.999Z'));
    await watcher.recordIssued(new Date('2026-10-02T17:00:00.000Z'));

    const windows = store.countDocuments.mock.calls.map(
      ([filter]) => filter.createdAt,
    );
    expect(windows).toEqual([
      { $gte: DAY_START, $lt: DAY_END },
      {
        $gte: DAY_END,
        $lt: new Date('2026-10-03T17:00:00.000Z'),
      },
    ]);
  });

  it.each([1, 49, 50])(
    'does not alert while the day has %i coupon(s), at or below the default 50',
    async (issued) => {
      const { watcher, store, alerts } = build();
      store.setIssued(DAY_START, issued);

      await watcher.recordIssued(NOON);

      expect(alerts.dispatch).not.toHaveBeenCalled();
      expect(alertLogs(warn)).toEqual([]);
    },
  );

  it('alerts once, with counts only, on the claim that takes the day past the threshold', async () => {
    const { watcher, store, alerts } = build();
    store.setIssued(DAY_START, 51);

    await watcher.recordIssued(NOON);

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    const [input] = alerts.dispatch.mock.calls[0] as [OpsAlertInput];
    expect(input).toEqual({
      event: EVENT,
      occurrenceId: 'daily-checkin-coupon-budget:2026-10-02',
      vars: {
        count: '51',
        threshold: '50',
        occurredAt: NOON.toISOString(),
      },
    });
    // Counts and the day only: no coupon code, no member.
    expect(JSON.stringify(input)).not.toMatch(/FREEWD|user|member/i);
    expect(alertLogs(warn)).toEqual([
      'daily_checkin_coupon_daily_alert day_key=2026-10-02 issued=51 threshold=50 status=sent',
    ]);
  });

  it('does not re-alert, or keep counting, for later claims the same Bangkok day', async () => {
    const { watcher, store, alerts } = build();
    store.setIssued(DAY_START, 51);
    await watcher.recordIssued(NOON);

    for (const issued of [52, 53, 80]) {
      store.setIssued(DAY_START, issued);
      await watcher.recordIssued(NOON);
    }

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(store.countDocuments).toHaveBeenCalledTimes(1);
    expect(alertLogs(warn)).toHaveLength(1);
  });

  it('alerts once across API instances: the ledger answers the second instance', async () => {
    const store = couponStore();
    const fence = opsAlertFence();
    const first = build(store, fence).watcher;
    const second = build(store, fence).watcher;

    store.setIssued(DAY_START, 51);
    await first.recordIssued(NOON);
    store.setIssued(DAY_START, 52);
    await second.recordIssued(NOON);
    store.setIssued(DAY_START, 53);
    await second.recordIssued(NOON);

    expect(await fence.sentCount()).toBe(1);
    // The second instance asked once, heard "already sent", and stopped.
    expect(fence.dispatch).toHaveBeenCalledTimes(2);
    expect(alertLogs(warn)).toHaveLength(1);
  });

  it('alerts even when concurrent claims both read a count past the threshold', async () => {
    const store = couponStore();
    const fence = opsAlertFence();
    const first = build(store, fence).watcher;
    const second = build(store, fence).watcher;
    store.setIssued(DAY_START, 52);

    await Promise.all([first.recordIssued(NOON), second.recordIssued(NOON)]);

    expect(await fence.sentCount()).toBe(1);
  });

  it('resets on a new Bangkok day', async () => {
    const { watcher, store, alerts } = build();
    store.setIssued(DAY_START, 51);
    await watcher.recordIssued(NOON);

    const nextNoon = new Date('2026-10-03T05:00:00.000Z');
    store.setIssued(DAY_END, 10);
    await watcher.recordIssued(nextNoon);
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);

    store.setIssued(DAY_END, 51);
    await watcher.recordIssued(nextNoon);

    expect(alerts.dispatch).toHaveBeenCalledTimes(2);
    expect(
      (alerts.dispatch.mock.calls[1] as [OpsAlertInput])[0].occurrenceId,
    ).toBe('daily-checkin-coupon-budget:2026-10-03');
  });

  it('never rejects when the count fails, and logs no error detail', async () => {
    const store = couponStore();
    store.countDocuments.mockImplementationOnce(() => ({
      exec: jest.fn(async () => {
        throw new Error('connection to mongodb://secret-host refused');
      }),
    }));
    const { watcher, alerts } = build(store);

    await expect(watcher.recordIssued(NOON)).resolves.toBeUndefined();

    expect(alerts.dispatch).not.toHaveBeenCalled();
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines).toEqual(['daily_checkin_coupon_alert_failed error=Error']);
  });

  it('never rejects when the alert dispatch throws', async () => {
    const store = couponStore();
    store.setIssued(DAY_START, 51);
    const alerts = {
      dispatch: jest.fn(async () => {
        throw new Error('transport exploded');
      }),
    };
    const { watcher } = build(store, alerts);

    await expect(watcher.recordIssued(NOON)).resolves.toBeUndefined();
  });

  it('tries again on the next claim when a dispatch failed before the ledger claimed it', async () => {
    const store = couponStore();
    store.setIssued(DAY_START, 51);
    const fence = opsAlertFence();
    fence.dispatch.mockResolvedValueOnce({ status: 'failed' });
    const { watcher } = build(store, fence);

    await watcher.recordIssued(NOON);
    store.setIssued(DAY_START, 52);
    await watcher.recordIssued(NOON);

    expect(fence.dispatch).toHaveBeenCalledTimes(2);
    expect(await fence.sentCount()).toBe(1);
    expect(alertLogs(warn)).toEqual([
      'daily_checkin_coupon_daily_alert day_key=2026-10-02 issued=51 threshold=50 status=failed',
      'daily_checkin_coupon_daily_alert day_key=2026-10-02 issued=52 threshold=50 status=sent',
    ]);
  });

  it('logs, and stops asking, when the ops mailbox is not configured', async () => {
    const store = couponStore();
    store.setIssued(DAY_START, 51);
    const alerts = {
      dispatch: jest.fn(async (): Promise<OpsAlertResult> => ({
        status: 'skipped_not_configured',
      })),
    };
    const { watcher } = build(store, alerts);

    await watcher.recordIssued(NOON);
    store.setIssued(DAY_START, 52);
    await watcher.recordIssued(NOON);

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(alertLogs(warn)).toEqual([
      'daily_checkin_coupon_daily_alert day_key=2026-10-02 issued=51 threshold=50 status=skipped_not_configured',
    ]);
  });

  it('honours a valid DAILY_CHECKIN_COUPON_DAILY_ALERT', async () => {
    process.env[ENV] = '10';
    const { watcher, store, alerts } = build();
    store.setIssued(DAY_START, 10);
    await watcher.recordIssued(NOON);
    expect(alerts.dispatch).not.toHaveBeenCalled();

    store.setIssued(DAY_START, 11);
    await watcher.recordIssued(NOON);

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(
      (alerts.dispatch.mock.calls[0] as [OpsAlertInput])[0].vars,
    ).toMatchObject({ count: '11', threshold: '10' });
  });

  it.each(['abc', '0', '-5', '1.5', '50 coupons', '1e3'])(
    'falls back to 50 for %p and warns once without echoing the value',
    async (raw) => {
      process.env[ENV] = raw;
      const { watcher, store, alerts } = build();

      store.setIssued(DAY_START, 50);
      await watcher.recordIssued(NOON);
      expect(alerts.dispatch).not.toHaveBeenCalled();

      store.setIssued(DAY_START, 51);
      await watcher.recordIssued(NOON);
      expect(alerts.dispatch).toHaveBeenCalledTimes(1);
      expect(
        (alerts.dispatch.mock.calls[0] as [OpsAlertInput])[0].vars,
      ).toMatchObject({ threshold: '50' });

      const configWarnings = warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.startsWith('daily_checkin_misconfigured'));
      expect(configWarnings).toEqual([
        'daily_checkin_misconfigured setting=DAILY_CHECKIN_COUPON_DAILY_ALERT fallback=50',
      ]);
      for (const line of configWarnings) {
        expect(line).not.toContain(`=${raw}`);
      }
    },
  );
});
