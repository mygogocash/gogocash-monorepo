import { ConflictException, Logger } from '@nestjs/common';
import { Lease } from 'src/data-access/lease.port';
import { DailyPointsLeaseLostError } from './daily-points-run-fence';
import { MongoDailyPointsAdapter } from './daily-points.mongo.adapter';
import { REFERRAL_REWARD_DEFAULTS } from './referral-reward-settings';
import { TasksService } from './tasksService';

jest.mock('src/utils/helper', () => ({
  rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
}));

/**
 * #6403 Parts 2b-1 and 2b-2: the service as these tests built it before the
 * daily points run moved behind the data-access layer, taking the same
 * stand-ins in the same positions. Every model stand-in now goes to the real
 * MongoDB adapter (each argument is evaluated once), so every model
 * assertion below still checks what is sent. The service holds no model: the
 * Point stand-in goes nowhere, as the service never read it.
 */
function tasksServiceOver(
  pointService: unknown,
  conversionModel: unknown,
  _pointModel: unknown,
  userModel: unknown,
  feeRateModel: unknown,
  referralPayoutModel: unknown,
  notifications: unknown,
  analytics: unknown,
  flowHealth?: unknown,
  referralProgramme?: unknown,
  offerModel?: unknown,
  walletAdjustmentModel?: unknown,
  leases?: unknown,
): TasksService {
  return new TasksService(
    pointService as never,
    notifications as never,
    analytics as never,
    new MongoDailyPointsAdapter(
      conversionModel as never,
      userModel as never,
      feeRateModel as never,
      referralPayoutModel as never,
      offerModel as never,
      walletAdjustmentModel as never,
    ),
    flowHealth as never,
    referralProgramme as never,
    leases as never,
  );
}

/**
 * The Offer model the nightly pass reads partner shops' live Max cap from
 * (#2847). No shop here has a cap of its own, so the global limit applies.
 */
const noCappedShops = () => ({
  find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
});

/*
 * Nest's logger, silenced for one test and read back by the test. Every spy is
 * restored after each test, so a failing test cannot leak a silenced logger
 * into the next one.
 */
const loggerSpies: jest.SpyInstance[] = [];
afterEach(() => {
  while (loggerSpies.length) loggerSpies.pop()?.mockRestore();
});
function silenceLogger(method: 'log' | 'warn' | 'error') {
  const spy = jest
    .spyOn(Logger.prototype, method)
    .mockImplementation(() => undefined);
  loggerSpies.push(spy);
  return spy;
}

describe('Point TasksService legacy purchase writer', () => {
  let service: TasksService;
  let pointService: {
    addPointsToUser: jest.Mock;
    hasOtherPurchaseCredit: jest.Mock;
  };
  let notifications: { dispatch: jest.Mock };
  let conversionModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
    updateMany: jest.Mock;
  };
  let userModel: { findById: jest.Mock };

  const conversion = {
    _id: 'mongo-conversion-id',
    conversion_id: 701,
    source: 'involve',
    user_id: { toString: () => '507f1f77bcf86cd799439011' },
    sale_amount: 250.9,
    // Brand's raw cashback, distinct from the friend's credited 250 so the
    // inviter's share cannot pass by coincidence.
    payout: 100,
    currency: 'THB',
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:701',
    legacy_point_amount: 250,
  };

  beforeEach(() => {
    pointService = {
      addPointsToUser: jest.fn().mockResolvedValue({}),
      // #3100: nothing in these fixtures is already credited by the retired job.
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    conversionModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };
    // The friend record these return is empty — nobody invited them — so the
    // referral hook settles no_referrer before any payout model is touched,
    // and bare stubs suffice.
    const pointModel = {
      findOne: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    const feeRateModel = {
      findOne: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    userModel = {
      findById: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    const referralPayoutModel = { updateOne: jest.fn() };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const analytics = {
      capture: jest.fn().mockResolvedValue(undefined),
    };
    service = tasksServiceOver(
      pointService as never,
      conversionModel as never,
      pointModel as never,
      userModel as never,
      feeRateModel as never,
      referralPayoutModel as never,
      notifications as never,
      analytics as never,
      undefined,
      undefined,
      noCappedShops() as never,
    );
  });

  it('given a purchase still owes its inviter and payouts are on hold > then the nightly pass waits without spending an attempt', async () => {
    /*
     * End to end through the real cron entry point, because the risk here is
     * wiring rather than arithmetic: a sweep composed into a module the worker
     * never boots would pass every unit test and retry nothing forever.
     *
     * Payouts are on the emergency hold here, which is the case that matters
     * most. An operator who holds payouts for a week must not come back to
     * find a week of real money marked permanently unpayable, so a hold has to
     * cost time and never one of the eight tries.
     */
    Object.assign(service as object, {
      referralProgramme: {
        ensureStartLine: jest.fn().mockResolvedValue(null),
        ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
        rewardSettings: jest.fn().mockResolvedValue({
          ...REFERRAL_REWARD_DEFAULTS,
          referral_bonus_paused: true,
        }),
      },
    });
    const owed = {
      ...conversion,
      _id: 'owed-conversion-id',
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
      referral_bonus_dispatch_status: 'pending',
      referral_bonus_dispatch_attempts: 2,
      referral_bonus_dispatch_percent: 15,
    };
    conversionModel.find.mockImplementation((filter: any) => ({
      lean: jest
        .fn()
        .mockResolvedValue(
          filter?.referral_bonus_dispatch_status ? [owed] : [],
        ),
    }));

    await service.handleCron();

    const sweepWrite = conversionModel.updateOne.mock.calls.find(
      ([filter]: any[]) => filter?._id === 'owed-conversion-id',
    );
    expect(sweepWrite).toBeDefined();
    const [, update] = sweepWrite as [unknown, any];
    expect(update.$set.referral_bonus_dispatch_status).toBe('pending');
    expect(update.$inc).toBeUndefined();
  });

  describe('scheduledHandleCron CRON_ENABLED gate', () => {
    const originalCronEnabled = process.env.CRON_ENABLED;

    afterEach(() => {
      if (originalCronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = originalCronEnabled;
    });

    it('given CRON_ENABLED=false > then skips the legacy point-award pass', async () => {
      process.env.CRON_ENABLED = 'false';
      const handleCron = jest
        .spyOn(service, 'handleCron')
        .mockResolvedValue(undefined);

      await service.scheduledHandleCron();

      expect(handleCron).not.toHaveBeenCalled();
    });

    it('given CRON_ENABLED unset > then delegates to handleCron once', async () => {
      delete process.env.CRON_ENABLED;
      const handleCron = jest
        .spyOn(service, 'handleCron')
        .mockResolvedValue(undefined);

      await service.scheduledHandleCron();

      expect(handleCron).toHaveBeenCalledTimes(1);
    });
  });

  it('queries only approved unmarked conversions and waits for every write', async () => {
    await service.handleCron();

    expect(conversionModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        add_point: { $ne: true },
        payout: { $gt: 0 },
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        $or: expect.any(Array),
      }),
    );

    // Every stored spelling of approved must be awarded points. This scan is
    // windowed, so a legacy `paid` row it skips is never granted its purchase
    // points, referral bonus or notification — not even after the status
    // backfill, because by then it has aged out of the window.
    const statusClause = (
      conversionModel.find.mock.calls[0][0] as {
        conversion_status: { $in: string[] };
      }
    ).conversion_status;
    for (const awarded of ['approved', 'paid']) {
      expect(statusClause.$in.includes(awarded)).toBe(true);
    }
    for (const skipped of ['pending', 'rejected', 'quarantined']) {
      expect(statusClause.$in.includes(skipped)).toBe(false);
    }

    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
    expect(conversionModel.updateMany).not.toHaveBeenCalled();
  });

  // #3100 review round 1: the payout sends no cashback.confirmed notice. The
  // notice calls the amount withdrawable cashback, and the payout pays points.
  it('given a reconciled conversion > then pays the points and sends no cashback.confirmed notice', async () => {
    conversionModel.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([conversion]),
    });

    await service.handleCron();

    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
    expect(notifications.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'cashback.confirmed' }),
    );
  });

  it('given two paid purchases > then neither sends a cashback.confirmed notice', async () => {
    const purchase = (conversionId: number) => ({
      ...conversion,
      _id: `paid-${conversionId}`,
      conversion_id: conversionId,
      legacy_point_payout_key: `legacy:purchase:conversion:involve:default:${conversionId}`,
    });
    conversionModel.find.mockReturnValueOnce({
      lean: jest.fn().mockResolvedValue([purchase(801), purchase(802)]),
    });

    await service.handleCron();

    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(2);
    expect(notifications.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'cashback.confirmed' }),
    );
  });

  it('uses the same durable purchase key in concurrent workers', async () => {
    conversionModel.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([conversion]),
    });

    await Promise.all([service.handleCron(), service.handleCron()]);

    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(2);
    for (const call of pointService.addPointsToUser.mock.calls) {
      expect(call).toEqual([
        '507f1f77bcf86cd799439011',
        250,
        701,
        undefined,
        'legacy:purchase:conversion:involve:default:701',
      ]);
    }
  });

  it('retries with the same key after the Point write succeeds but add_point marking crashes', async () => {
    conversionModel.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([conversion]),
    });
    conversionModel.updateOne
      .mockRejectedValueOnce(new Error('crash after point'))
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 });

    const errored = silenceLogger('error');

    // #3100: the pass now fails after every other purchase is paid, and the
    // cause is logged against the conversion rather than thrown unchanged.
    await expect(service.handleCron()).rejects.toThrow(
      'Purchase payout: 1 purchase(s) failed',
    );
    expect(errored).toHaveBeenCalledWith(
      expect.stringContaining('Purchase payout failed for conversion'),
      expect.stringContaining('crash after point'),
    );
    await expect(service.handleCron()).resolves.toBeUndefined();

    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(2);
    expect(pointService.addPointsToUser.mock.calls[0][4]).toBe(
      pointService.addPointsToUser.mock.calls[1][4],
    );
  });

  it('namespaces identically numbered conversions by source', async () => {
    conversionModel.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([
        conversion,
        {
          ...conversion,
          _id: 'other',
          source: 'optimise',
          legacy_point_payout_key:
            'legacy:purchase:conversion:optimise:default:701',
        },
      ]),
    });

    await service.handleCron();

    expect(
      pointService.addPointsToUser.mock.calls.map((call) => call[4]),
    ).toEqual([
      'legacy:purchase:conversion:involve:default:701',
      'legacy:purchase:conversion:optimise:default:701',
    ]);
  });

  it('given one purchase fails to pay > then the rest of the night is still paid, the sweep still runs, and the pass fails loudly at the end', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    const logged = silenceLogger('log');
    const errored = silenceLogger('error');
    const purchase = (conversionId: number) => ({
      ...conversion,
      _id: `row-${conversionId}`,
      conversion_id: conversionId,
      legacy_point_payout_key: `legacy:purchase:conversion:involve:default:${conversionId}`,
    });
    conversionModel.find.mockReturnValueOnce({
      lean: jest
        .fn()
        .mockResolvedValue([purchase(701), purchase(702), purchase(703)]),
    });
    pointService.addPointsToUser
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('ledger unavailable'))
      .mockResolvedValueOnce({});

    await expect(service.handleCron()).rejects.toThrow(
      'Purchase payout: 1 purchase(s) failed',
    );

    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(3);
    const completed = conversionModel.updateOne.mock.calls
      .filter(([, update]: any[]) => update?.$set?.add_point === true)
      .map(([filter]: any[]) => filter._id);
    expect(completed).toEqual(['row-701', 'row-703']);
    // The award scan, then the unsettled-bonus sweep.
    expect(conversionModel.find).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledWith(
      'Purchase payout award: paid=2 points=500 skipped=none failed=1',
    );
    expect(errored).toHaveBeenCalledWith(
      'Purchase payout failed for conversion row-702.',
      expect.any(String),
    );
  });

  it('given a ready purchase the retired job already credited > then the pass skips it as legacy_point_exists, pays nobody and does not throw', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    const logged = silenceLogger('log');
    conversionModel.find.mockReturnValueOnce({
      lean: jest.fn().mockResolvedValue([conversion]),
    });
    pointService.hasOtherPurchaseCredit.mockResolvedValue(true);

    await expect(service.handleCron()).resolves.toBeUndefined();

    expect(pointService.hasOtherPurchaseCredit).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      701,
      'legacy:purchase:conversion:involve:default:701',
    );
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      'Purchase payout award: paid=0 points=0 skipped=legacy_point_exists=1 failed=0',
    );
  });

  it('given a ready purchase the retired job already credited > then it names the skip in a WARN line with its conversion id', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    silenceLogger('log');
    const warned = silenceLogger('warn');
    conversionModel.find.mockReturnValueOnce({
      lean: jest.fn().mockResolvedValue([conversion]),
    });
    pointService.hasOtherPurchaseCredit.mockResolvedValue(true);

    await service.handleCron();

    expect(warned).toHaveBeenCalledWith(
      'Purchase payout skipped conversion mongo-conversion-id: legacy_point_exists',
    );
  });

  it('given two paid purchases of 200 and 50 points and one skipped purchase of 300 > then the award line totals only the paid ones, as 250', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    const logged = silenceLogger('log');
    silenceLogger('warn');
    const purchase = (conversionId: number, points: number) => ({
      ...conversion,
      _id: `row-${conversionId}`,
      conversion_id: conversionId,
      legacy_point_payout_key: `legacy:purchase:conversion:involve:default:${conversionId}`,
      legacy_point_amount: points,
    });
    pointService.hasOtherPurchaseCredit.mockImplementation(
      async (_userId: string, conversionId: number) => conversionId === 903,
    );
    conversionModel.find.mockReturnValueOnce({
      lean: jest
        .fn()
        .mockResolvedValue([
          purchase(901, 200),
          purchase(902, 50),
          purchase(903, 300),
        ]),
    });

    await service.handleCron();

    expect(logged).toHaveBeenCalledWith(
      'Purchase payout award: paid=2 points=250 skipped=legacy_point_exists=1 failed=0',
    );
  });

  /*
   * #5602 item 2 (founder answer A, "hold", 6 Nov 2026): the nightly pass is
   * the scheduled payer, so it holds a closed, disabled or frozen member's
   * purchase through the same shared writer, and both of its scan shapes keep
   * a held purchase in reach after its window.
   */
  describe('#5602: a closed, disabled or frozen member is held, not paid', () => {
    const MEMBER = '507f1f77bcf86cd799439011';
    const HELD = { purchase_points_held_at: { $exists: true } };

    it('given the member wallet is frozen > then no points and no completion; the row is stamped held, counted as member_on_hold, named in one structured line, and the pass does not fail', async () => {
      delete process.env.PURCHASE_PAYOUT_REPAIR;
      const logged = silenceLogger('log');
      const warned = silenceLogger('warn');
      conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([conversion]),
      });
      userModel.findById.mockImplementation(
        (id: unknown, projection: unknown) => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              typeof projection !== 'string' && String(id) === MEMBER
                ? { wallet_frozen: true }
                : null,
            ),
        }),
      );

      await expect(service.handleCron()).resolves.toBeUndefined();

      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
      const completions = conversionModel.updateOne.mock.calls.filter(
        ([, update]: any[]) => update?.$set?.add_point === true,
      );
      expect(completions).toHaveLength(0);
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        {
          _id: 'mongo-conversion-id',
          add_point: { $ne: true },
          legacy_point_reconciliation_status: 'ready',
          legacy_point_payout_key:
            'legacy:purchase:conversion:involve:default:701',
        },
        {
          $min: { purchase_points_held_at: expect.any(Date) },
          $set: { purchase_points_hold_reason: 'frozen' },
        },
      );
      // #5862 P-L3: the member is named by the last 6 characters of the id
      // (`userRef`), never the full id, since the log export forwards it.
      expect(warned).toHaveBeenCalledWith({
        event: 'purchase_points_held',
        conversion: 'mongo-conversion-id',
        userRef: MEMBER.slice(-6),
        reason: 'frozen',
      });
      expect(JSON.stringify(warned.mock.calls)).not.toContain(MEMBER);
      expect(logged).toHaveBeenCalledWith(
        'Purchase payout award: paid=0 points=0 skipped=member_on_hold=1 failed=0',
      );
    });

    it('given a row already held for the same reason > then it is counted as member_on_hold but not logged again and not rewritten', async () => {
      delete process.env.PURCHASE_PAYOUT_REPAIR;
      const logged = silenceLogger('log');
      const warned = silenceLogger('warn');
      conversionModel.find.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([
          {
            ...conversion,
            purchase_points_held_at: new Date('2026-09-01T00:00:00.000Z'),
            purchase_points_hold_reason: 'frozen',
          },
        ]),
      });
      userModel.findById.mockImplementation(
        (id: unknown, projection: unknown) => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              typeof projection !== 'string' && String(id) === MEMBER
                ? { wallet_frozen: true }
                : null,
            ),
        }),
      );

      await expect(service.handleCron()).resolves.toBeUndefined();

      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
      const holdWrites = conversionModel.updateOne.mock.calls.filter(
        ([, update]: any[]) => update?.$min?.purchase_points_held_at,
      );
      expect(holdWrites).toHaveLength(0);
      // An erased account never opens again: its held rows must not log a
      // line every night; the summary still counts them.
      expect(warned).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'purchase_points_held' }),
      );
      expect(logged).toHaveBeenCalledWith(
        'Purchase payout award: paid=0 points=0 skipped=member_on_hold=1 failed=0',
      );
    });

    it('given the repair is unset > then the shopping-date window or a held stamp lets a purchase in', async () => {
      delete process.env.PURCHASE_PAYOUT_REPAIR;

      await service.handleCron();

      const award = conversionModel.find.mock.calls[0][0] as Record<
        string,
        any
      >;
      const window = award.$and[0].$or as Record<string, any>[];
      expect(window).toHaveLength(2);
      expect(window[0].datetime_conversion.$gte).toBeInstanceOf(Date);
      expect(window[1]).toEqual(HELD);
    });

    it('given report mode > then the approval-date window or a held stamp lets a purchase in', async () => {
      process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
      try {
        await service.handleCron();
      } finally {
        delete process.env.PURCHASE_PAYOUT_REPAIR;
      }

      const award = conversionModel.find.mock.calls.find(
        ([filter]: any[]) =>
          filter?.legacy_point_reconciliation_status === 'ready',
      )?.[0] as Record<string, any>;
      const window = award.$and[1].$or as Record<string, any>[];
      expect(window).toHaveLength(2);
      expect(JSON.stringify(window[0])).toContain('lifecycle_occurred_at');
      expect(window[1]).toEqual(HELD);
    });
  });

  describe('the referral bonus settle step (#3484 S2a)', () => {
    const original = process.env.REFERRAL_BONUS_SETTLE_ENABLED;
    afterEach(() => {
      if (original === undefined)
        delete process.env.REFERRAL_BONUS_SETTLE_ENABLED;
      else process.env.REFERRAL_BONUS_SETTLE_ENABLED = original;
    });

    it('runs in the nightly pass and reads the pending minted bonuses', async () => {
      process.env.REFERRAL_BONUS_SETTLE_ENABLED = 'dry-run';
      Object.assign(service as object, {
        referralProgramme: {
          ensureStartLine: jest.fn().mockResolvedValue(null),
          ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
          rewardSettings: jest.fn().mockResolvedValue({
            ...REFERRAL_REWARD_DEFAULTS,
          }),
        },
      });

      await service.handleCron();

      const settleRead = conversionModel.find.mock.calls.find(
        ([filter]: any[]) =>
          filter?.offer_name === 'referral_bonus_conversion' &&
          filter?.conversion_status === 'pending',
      );
      expect(settleRead).toBeDefined();
    });
  });

  describe('referral bonus wiring (friend stamped eligible at sign-up, #3101)', () => {
    const original = process.env.REFERRAL_BONUS_ENABLED;
    // Minted before the #3484 cut-over, so the bonus is written approved here.
    beforeEach(() =>
      jest.useFakeTimers().setSystemTime(new Date('2026-10-27T12:00:00+07:00')),
    );
    afterEach(() => {
      jest.useRealTimers();
      if (original === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
      else process.env.REFERRAL_BONUS_ENABLED = original;
    });

    it('pays the inviter cash — 10% of the brand raw cashback — after the friend is credited', async () => {
      // Retired by #3101; held at 'false' to prove payouts no longer read it.
      process.env.REFERRAL_BONUS_ENABLED = 'false';
      const referrerId = '507f1f77bcf86cd7994390ff';
      const pointModel = { findOne: jest.fn() };
      // referrerLookup: the friend's User record carries referred_by.
      const userModel = {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            referred_by: referrerId,
            referral_bonus_eligible: true,
          }),
        }),
      };
      const feeRateModel = {
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 10 }),
        }),
      };
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        countDocuments: jest.fn().mockResolvedValue(0),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        pointModel as never,
        userModel as never,
        feeRateModel as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        undefined,
        noCappedShops() as never,
      );
      conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([conversion]),
      });

      await svc.handleCron();

      // The inviter is paid CASH — a conversion in their wallet, not points.
      const bonusWrite = conversionModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as Record<string, unknown>)?.referral_bonus_payout_key !==
          undefined,
      );
      expect(bonusWrite).toBeDefined();
      expect(bonusWrite[0]).toEqual({
        referral_bonus_payout_key:
          'referral:bonus:v1:source:legacy:purchase:conversion:involve:default:701',
      });
      const minted = (
        bonusWrite[1] as { $setOnInsert: Record<string, unknown> }
      ).$setOnInsert;
      // 10% of the BRAND's 100, not of the friend's credited 250.
      expect(minted.payout).toBe(10);
      expect(minted.currency).toBe('THB');
      expect(minted.conversion_status).toBe('approved');
      expect(minted.offer_name).toBe('referral_bonus_conversion');
      expect(String(minted.user_id)).toBe(referrerId);
      // The inviter never receives POINTS for this — points are a quest score.
      const pointBonus = pointService.addPointsToUser.mock.calls.find(
        (c: unknown[]) => c[3] === 'referral_bonus',
      );
      expect(pointBonus).toBeUndefined();
      // one immutable audit row
      expect(referralPayoutModel.updateOne).toHaveBeenCalledTimes(1);
    });

    it('given the friend’s eleventh conversion > the friend is credited as normal and the inviter gets nothing', async () => {
      // Retired by #3101; held at 'false' to prove payouts no longer read it.
      process.env.REFERRAL_BONUS_ENABLED = 'false';
      const referrerId = '507f1f77bcf86cd7994390ff';
      const pointModel = { findOne: jest.fn() };
      const userModel = {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            referred_by: referrerId,
            referral_bonus_eligible: true,
          }),
        }),
      };
      const feeRateModel = {
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 10 }),
        }),
      };
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        // Ten already paid for this friend, excluding the one being processed.
        countDocuments: jest.fn().mockResolvedValue(10),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        pointModel as never,
        userModel as never,
        feeRateModel as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        undefined,
        noCappedShops() as never,
      );
      conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([conversion]),
      });

      await svc.handleCron();

      // The friend still earns their own cashback in full — the ceiling is on
      // the inviter's share, never on the shopper.
      expect(pointService.addPointsToUser).toHaveBeenCalled();
      // No bonus minted, and no audit row claiming one was.
      const bonusWrite = conversionModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as Record<string, unknown>)?.referral_bonus_payout_key !==
          undefined,
      );
      expect(bonusWrite).toBeUndefined();
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a friend who signed up while the bonus was off > the friend is credited, the inviter gets nothing, and the purchase settles ineligible', async () => {
      const referrerId = '507f1f77bcf86cd7994390ff';
      const userModel = {
        findById: jest.fn().mockReturnValue({
          // Invited, but stamped off at sign-up (case 2 of #3101).
          lean: jest.fn().mockResolvedValue({
            referred_by: referrerId,
            referral_bonus_eligible: false,
          }),
        }),
      };
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        countDocuments: jest.fn().mockResolvedValue(0),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        { findOne: jest.fn() } as never,
        userModel as never,
        {
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 10 }),
          }),
        } as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        {
          ensureStartLine: jest.fn().mockResolvedValue(null),
          ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
          // The live switch is ON tonight. It must not reach back to a friend
          // who signed up while it was off.
          rewardSettings: jest.fn().mockResolvedValue({
            ...REFERRAL_REWARD_DEFAULTS,
            referral_bonus_enabled: true,
          }),
        } as never,
        noCappedShops() as never,
      );
      conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([conversion]),
      });

      await svc.handleCron();

      expect(pointService.addPointsToUser).toHaveBeenCalled();
      const bonusWrite = conversionModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as Record<string, unknown>)?.referral_bonus_payout_key !==
          undefined,
      );
      expect(bonusWrite).toBeUndefined();
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
      const settled = conversionModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[1] as { $set?: Record<string, unknown> })?.$set
            ?.referral_bonus_dispatch_outcome === 'ineligible',
      );
      expect(settled).toBeDefined();
      expect(
        (settled![1] as { $set: Record<string, unknown> }).$set
          .referral_bonus_dispatch_status,
      ).toBe('settled');
    });
  });

  /*
   * #4336 review round 2 (L-d, mutants SWEEP1 and SWEEP2): the nightly sweep
   * asks the bonus about the account whose tag or click made the purchase
   * (the merge pin), and counts the purchase's owner as the friend too.
   */
  describe('a purchase a merge moved to the kept account (#4336)', () => {
    const KEPT = '507f1f77bcf86cd799439011';
    const CLOSED = '507f1f77bcf86cd7994390cc';
    const INVITER = '507f1f77bcf86cd7994390aa';

    const owed = {
      ...conversion,
      _id: 'moved-owed-id',
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
      referral_bonus_dispatch_status: 'pending',
      referral_bonus_dispatch_attempts: 2,
      referral_bonus_dispatch_percent: 15,
      lifecycle_occurred_at: new Date('2026-09-25T00:00:00.000Z'),
      merged_from_user_id: CLOSED,
    };

    function nightlyPass(users: Record<string, Record<string, unknown>>) {
      conversionModel.find.mockImplementation(
        (filter: Record<string, unknown> | undefined) => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              filter?.referral_bonus_dispatch_status ? [owed] : [],
            ),
        }),
      );
      const userModel = {
        findById: jest.fn((id: unknown) => ({
          lean: jest.fn().mockResolvedValue(users[String(id)] ?? null),
        })),
      };
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        countDocuments: jest.fn().mockResolvedValue(0),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        { findOne: jest.fn() } as never,
        userModel as never,
        {
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 15 }),
          }),
        } as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        {
          ensureStartLine: jest.fn().mockResolvedValue(null),
          ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
          rewardSettings: jest.fn().mockResolvedValue({
            ...REFERRAL_REWARD_DEFAULTS,
            inviter_bonus_started_at: new Date('2026-09-22T14:27:00.000Z'),
          }),
        } as never,
        noCappedShops() as never,
      );
      return { svc, userModel, referralPayoutModel };
    }

    const planFor = () =>
      conversionModel.updateOne.mock.calls.find(
        (args: unknown[]) =>
          (args[0] as { _id?: unknown })?._id === 'moved-owed-id',
      )?.[1] as { $set: Record<string, unknown> } | undefined;

    it('given a pinned purchase > the sweep reads the closed account as the friend, never the kept owner', async () => {
      const { svc, userModel } = nightlyPass({
        [CLOSED]: { referred_by: INVITER, referral_bonus_eligible: false },
        [KEPT]: { referred_by: INVITER, referral_bonus_eligible: false },
      });

      await svc.handleCron();

      expect(String(userModel.findById.mock.calls[0][0])).toBe(CLOSED);
      expect(planFor()?.$set.referral_bonus_dispatch_outcome).toBe(
        'ineligible',
      );
    });

    it('given the closed account was invited by the kept owner > the sweep settles it as a self-referral and pays nobody', async () => {
      const { svc, referralPayoutModel } = nightlyPass({
        [CLOSED]: { referred_by: KEPT, referral_bonus_eligible: true },
        [KEPT]: {},
      });

      await svc.handleCron();

      expect(planFor()?.$set.referral_bonus_dispatch_outcome).toBe(
        'self_referral',
      );
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });
  });

  /*
   * #3101, coordinator decision: an account with NO stamp is unknown, so a
   * deploy can never be the moment its owed bonus is written off. Its
   * purchases wait — exactly like held ones — until the backfill stamps the
   * account, and the first pass after that pays them once.
   */
  describe('a friend with no sign-up stamp waits for the backfill', () => {
    const inviterId = '507f1f77bcf86cd7994390ff';

    const owed = {
      ...conversion,
      _id: 'unstamped-owed-id',
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
      referral_bonus_dispatch_status: 'pending',
      referral_bonus_dispatch_attempts: 2,
      referral_bonus_dispatch_percent: 15,
      lifecycle_occurred_at: new Date('2026-09-25T00:00:00.000Z'),
    };

    function nightlyPass(friend: Record<string, unknown>) {
      conversionModel.find.mockImplementation(
        (filter: Record<string, unknown> | undefined) => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              filter?.referral_bonus_dispatch_status ? [owed] : [],
            ),
        }),
      );
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        countDocuments: jest.fn().mockResolvedValue(0),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        { findOne: jest.fn() } as never,
        {
          findById: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(friend),
          }),
        } as never,
        {
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 15 }),
          }),
        } as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        {
          ensureStartLine: jest.fn().mockResolvedValue(null),
          ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
          rewardSettings: jest.fn().mockResolvedValue({
            ...REFERRAL_REWARD_DEFAULTS,
            // A start line before the purchase's approval, as in production.
            inviter_bonus_started_at: new Date('2026-09-22T14:27:00.000Z'),
          }),
        } as never,
        noCappedShops() as never,
      );
      return { svc, referralPayoutModel };
    }

    const planFor = () => {
      const call = conversionModel.updateOne.mock.calls.find(
        (args: unknown[]) =>
          (args[0] as { _id?: unknown })?._id === 'unstamped-owed-id',
      );
      return call?.[1] as
        | { $set: Record<string, unknown>; $inc?: Record<string, number> }
        | undefined;
    };
    const bonusCredits = () =>
      conversionModel.updateOne.mock.calls.filter(
        (args: unknown[]) =>
          (args[0] as { referral_bonus_payout_key?: unknown })
            ?.referral_bonus_payout_key !== undefined,
      );

    it('given the stamp is missing > the sweep keeps the purchase owed: not settled, no attempt spent, nothing paid', async () => {
      const { svc, referralPayoutModel } = nightlyPass({
        referred_by: inviterId,
      });

      await svc.handleCron();

      const plan = planFor();
      expect(plan).toBeDefined();
      expect(plan?.$set.referral_bonus_dispatch_status).toBe('pending');
      expect(plan?.$set).not.toHaveProperty('referral_bonus_dispatch_outcome');
      expect(plan?.$inc).toBeUndefined();
      expect(bonusCredits()).toHaveLength(0);
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the stamp is explicitly false > the sweep settles it ineligible and pays nobody', async () => {
      const { svc, referralPayoutModel } = nightlyPass({
        referred_by: inviterId,
        referral_bonus_eligible: false,
      });

      await svc.handleCron();

      const plan = planFor();
      expect(plan?.$set.referral_bonus_dispatch_status).toBe('settled');
      expect(plan?.$set.referral_bonus_dispatch_outcome).toBe('ineligible');
      expect(bonusCredits()).toHaveLength(0);
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the backfill then stamps the friend true > the next pass pays the waiting purchase once', async () => {
      const friend: Record<string, unknown> = { referred_by: inviterId };
      const first = nightlyPass(friend);
      await first.svc.handleCron();
      expect(planFor()?.$set.referral_bonus_dispatch_status).toBe('pending');
      expect(bonusCredits()).toHaveLength(0);

      // The backfill stamps the account, then the next night runs.
      friend.referral_bonus_eligible = true;
      conversionModel.updateOne.mockClear();
      const second = nightlyPass(friend);
      await second.svc.handleCron();

      const plan = planFor();
      expect(plan?.$set.referral_bonus_dispatch_status).toBe('settled');
      expect(plan?.$set.referral_bonus_dispatch_outcome).toBe('paid');
      const credits = bonusCredits();
      expect(credits).toHaveLength(1);
      const [, credit] = credits[0] as [
        unknown,
        { $setOnInsert: Record<string, unknown> },
      ];
      // 15% of the brand's raw 100, credited once, insert-only.
      expect(Object.keys(credit)).toEqual(['$setOnInsert']);
      expect(credit.$setOnInsert.payout).toBe(15);
      expect(String(credit.$setOnInsert.user_id)).toBe(inviterId);
      expect(second.referralPayoutModel.updateOne).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * The programme's start line only reaches the sweep through the service's
   * TENTH constructor argument. Every other construction in this file stops at
   * the eighth, so `referralProgramme` is undefined, `rewardSettings` is
   * undefined, `programmeStartedAt` is never composed, and the launch gate in
   * the bonus writer does not run at all — the approval date the sweep passes
   * could be replaced with a constant null and the whole suite would stay
   * green. These two tests are the only place that wiring is observed, and
   * they are what makes deleting it a test failure rather than a silent
   * behaviour change on a money path.
   */
  describe('the programme start line reaches the unsettled-bonus sweep', () => {
    const originalEnabled = process.env.REFERRAL_BONUS_ENABLED;
    // The instant the programme was switched on. Everything approved before it
    // belongs to a world in which no inviter had been promised anything.
    const launchedAt = new Date('2026-09-01T00:00:00.000Z');
    const inviterId = '507f1f77bcf86cd7994390ff';

    afterEach(() => {
      if (originalEnabled === undefined) {
        delete process.env.REFERRAL_BONUS_ENABLED;
      } else {
        process.env.REFERRAL_BONUS_ENABLED = originalEnabled;
      }
    });

    /** A completed purchase that still owes its inviter, approved when given. */
    const owedSince = (id: string, approvedAt: Date) => ({
      ...conversion,
      _id: id,
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
      referral_bonus_dispatch_status: 'pending',
      referral_bonus_dispatch_attempts: 0,
      // The rate this purchase was earned at, so the payout below is decided by
      // the fixture rather than by whatever the live settings happen to say.
      referral_bonus_dispatch_percent: 15,
      lifecycle_occurred_at: approvedAt,
    });

    function sweepHarness(owed: Record<string, unknown>) {
      // Retired by #3101; held at 'false' to prove payouts no longer read it.
      process.env.REFERRAL_BONUS_ENABLED = 'false';
      /*
       * Only the sweep's own query hands back the owed row. The award scan runs
       * first and adds everything it touches to `triedThisPass`, so a row
       * returned to both would be skipped by the sweep and prove nothing.
       */
      conversionModel.find.mockImplementation(
        (filter: Record<string, unknown> | undefined) => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              filter?.referral_bonus_dispatch_status ? [owed] : [],
            ),
        }),
      );
      const userModel = {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            referred_by: inviterId,
            referral_bonus_eligible: true,
          }),
        }),
      };
      const feeRateModel = {
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 15 }),
        }),
      };
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        countDocuments: jest.fn().mockResolvedValue(0),
      };
      /*
       * The tenth argument, and the point of these tests. `rewardSettings`
       * carrying a real `inviter_bonus_started_at` is the only way the writer's
       * `programmeStartedAt` is ever composed; `ensureStartLine` is what the
       * nightly pass calls before it reads anything.
       */
      const referralProgramme = {
        ensureStartLine: jest.fn().mockResolvedValue(launchedAt),
        ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
        rewardSettings: jest.fn().mockResolvedValue({
          ...REFERRAL_REWARD_DEFAULTS,
          inviter_bonus_started_at: launchedAt,
        }),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
        userModel as never,
        feeRateModel as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        // No scheduled-flow health reporter; this pass is driven by hand.
        undefined,
        referralProgramme as never,
        noCappedShops() as never,
      );
      return { svc, referralPayoutModel, referralProgramme };
    }

    /** What the sweep recorded against one conversion, if it recorded anything. */
    function sweepPlanFor(id: string) {
      const call = conversionModel.updateOne.mock.calls.find(
        (args: unknown[]) => (args[0] as { _id?: unknown })?._id === id,
      );
      return call?.[1] as
        | { $set: Record<string, unknown>; $inc?: Record<string, number> }
        | undefined;
    }

    it('given a purchase approved before the programme started > then the sweep settles it before_launch and pays nobody', async () => {
      const { svc, referralPayoutModel, referralProgramme } = sweepHarness(
        owedSince(
          'pre-launch-conversion-id',
          new Date('2026-08-31T23:59:00.000Z'),
        ),
      );

      await svc.handleCron();

      expect(referralProgramme.ensureStartLine).toHaveBeenCalled();
      // #2586 — the nightly pass draws the referral v2 line too.
      expect(referralProgramme.ensureReferralV2StartLine).toHaveBeenCalled();
      const plan = sweepPlanFor('pre-launch-conversion-id');
      expect(plan).toBeDefined();
      expect(plan?.$set.referral_bonus_dispatch_status).toBe('settled');
      // The decision itself, not merely "it stopped". A row settled for any
      // other reason would mean the launch gate never saw this purchase.
      expect(plan?.$set.referral_bonus_dispatch_outcome).toBe('before_launch');
      /*
       * A settled answer costs no attempt. Spending one here would be the
       * failure idiom, and a purchase the programme deliberately declined must
       * never look like a payment that ran out of retries.
       */
      expect(plan?.$inc).toBeUndefined();
      // Nothing was credited and no audit row claims anything was.
      expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
      const bonusCredit = conversionModel.updateOne.mock.calls.find(
        (args: unknown[]) =>
          (args[0] as { referral_bonus_payout_key?: unknown })
            ?.referral_bonus_payout_key !== undefined,
      );
      expect(bonusCredit).toBeUndefined();
    });

    it('given the same purchase approved after the programme started > then the sweep pays the inviter and settles paid', async () => {
      const { svc, referralPayoutModel } = sweepHarness(
        owedSince(
          'post-launch-conversion-id',
          new Date('2026-09-02T00:00:00.000Z'),
        ),
      );

      await svc.handleCron();

      const plan = sweepPlanFor('post-launch-conversion-id');
      expect(plan).toBeDefined();
      expect(plan?.$set.referral_bonus_dispatch_status).toBe('settled');
      expect(plan?.$set.referral_bonus_dispatch_outcome).toBe('paid');
      expect(plan?.$inc).toBeUndefined();
      // Real money: 15% of the brand's raw 100, credited as cashback in the
      // inviter's wallet, with one immutable audit row beside it.
      const bonusCredit = conversionModel.updateOne.mock.calls.find(
        (args: unknown[]) =>
          (args[0] as { referral_bonus_payout_key?: unknown })
            ?.referral_bonus_payout_key !== undefined,
      );
      expect(bonusCredit).toBeDefined();
      const [, credit] = bonusCredit as [
        unknown,
        { $setOnInsert: Record<string, unknown> },
      ];
      const minted = credit.$setOnInsert;
      expect(minted.payout).toBe(15);
      expect(String(minted.user_id)).toBe(inviterId);
      expect(referralPayoutModel.updateOne).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * #2847. The inviter earns 15% of what the wallet actually pays the friend.
   * At a partner shop (Involve and the other networks) the wallet caps the
   * friend at the shop's LIVE Max cap, but the bonus was worked out against
   * the global safety limit, because only manual clicks carry a cap snapshot.
   * The issue's example: 2,000 raw, 30% fee -> 1,400, shop cap 50. The friend
   * receives 50, so the inviter is owed 7.50 — and was paid 210.
   *
   * Driven through the real nightly pass, writer and bonus engine: the defect
   * was in the wiring between them, which a mocked hook cannot see.
   */
  describe("the inviter's share follows the partner shop's Max cap (#2847)", () => {
    const originalEnabled = process.env.REFERRAL_BONUS_ENABLED;
    const inviterId = '507f1f77bcf86cd7994390ff';
    /** After the Max cap disclosure cutoff, so a cap applies. */
    const CAPPED_ERA = new Date('2026-09-01T00:00:00.000Z');
    /** Before it: the wallet pays fee-only, so the bonus must too. */
    const GRANDFATHERED = new Date('2026-07-01T00:00:00.000Z');
    const PARTNER_OFFER_ID = 9001;

    afterEach(() => {
      if (originalEnabled === undefined) {
        delete process.env.REFERRAL_BONUS_ENABLED;
      } else {
        process.env.REFERRAL_BONUS_ENABLED = originalEnabled;
      }
    });

    const purchase = (over: Record<string, unknown> = {}) => ({
      ...conversion,
      offer_id: PARTNER_OFFER_ID,
      payout: 2000,
      datetime_conversion: CAPPED_ERA,
      ...over,
    });

    function harness(
      offers: Record<string, unknown>[],
      rows: { award?: unknown[]; owed?: unknown[] },
      referralProgramme?: unknown,
    ) {
      // Retired by #3101; held at 'false' to prove payouts no longer read it.
      process.env.REFERRAL_BONUS_ENABLED = 'false';
      conversionModel.find.mockImplementation(
        (filter: Record<string, unknown> | undefined) => ({
          lean: jest
            .fn()
            .mockResolvedValue(
              filter?.referral_bonus_dispatch_status
                ? (rows.owed ?? [])
                : (rows.award ?? []),
            ),
        }),
      );
      const offerModel = {
        find: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(offers),
        }),
      };
      const referralPayoutModel = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
        countDocuments: jest.fn().mockResolvedValue(0),
      };
      const svc = tasksServiceOver(
        pointService as never,
        conversionModel as never,
        { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
        {
          findById: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({
              referred_by: inviterId,
              referral_bonus_eligible: true,
            }),
          }),
        } as never,
        {
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({
              referral_bonus_percent: 15,
              system: 30,
              max_cap: 100000,
            }),
          }),
        } as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        referralProgramme as never,
        offerModel as never,
      );
      return { svc, offerModel, referralPayoutModel };
    }

    const auditRows = (referralPayoutModel: { updateOne: jest.Mock }) =>
      referralPayoutModel.updateOne.mock.calls.map(
        ([, update]: [unknown, { $setOnInsert: Record<string, unknown> }]) =>
          update.$setOnInsert,
      );

    it('given a partner shop with a Max cap of 50 > then the inviter gets 15% of the 50 the friend receives', async () => {
      const { svc, referralPayoutModel } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 50 }],
        { award: [purchase()] },
      );

      await svc.handleCron();

      const [audit] = auditRows(referralPayoutModel);
      expect(audit.source_net_cashback).toBe(50);
      expect(audit.bonus_amount).toBe(7.5);
    });

    it('given many purchases in one pass > then the shops are read in one query, not one per purchase', async () => {
      const { svc, offerModel } = harness(
        [
          { offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 50 },
          { offer_id: 9002, source: 'involve', max_cap: 80 },
        ],
        {
          award: [
            purchase({ _id: 'a' }),
            purchase({ _id: 'b' }),
            purchase({ _id: 'c', offer_id: 9002 }),
          ],
        },
      );

      await svc.handleCron();

      expect(offerModel.find).toHaveBeenCalledTimes(1);
      expect(offerModel.find.mock.calls[0][0]).toEqual({
        offer_id: { $in: [PARTNER_OFFER_ID, 9002] },
      });
    });

    /*
     * #2837 / D1: a shop Max cap of 0 is Off, so the wallet caps the friend at
     * the global safety limit, and the inviter is paid their share of that.
     */
    it('given the shop has a Max cap of 0 > then the global safety limit applies, as in the wallet', async () => {
      const { svc, referralPayoutModel } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 0 }],
        { award: [purchase({ _id: 'zero-cap' })] },
      );

      await svc.handleCron();

      // 1,400 is under the 100,000 safety limit, so the friend keeps it all.
      const [audit] = auditRows(referralPayoutModel);
      expect(audit.source_net_cashback).toBe(1400);
      expect(audit.bonus_amount).toBe(210);
    });

    it('given the shop has no Max cap of its own > then the global safety limit applies, as in the wallet', async () => {
      const { svc, referralPayoutModel } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve' }],
        { award: [purchase()] },
      );

      await svc.handleCron();

      // 1,400 is under the 100,000 safety limit, so the friend keeps it all.
      const [audit] = auditRows(referralPayoutModel);
      expect(audit.source_net_cashback).toBe(1400);
      expect(audit.bonus_amount).toBe(210);
    });

    it('given a manual-link purchase > then its click-time cap snapshot still decides, unchanged', async () => {
      const { svc, referralPayoutModel } = harness(
        // A live offer cap that disagrees with the snapshot must not win.
        [{ offer_id: PARTNER_OFFER_ID, source: 'manual', max_cap: 900 }],
        {
          award: [
            purchase({
              catalog_offer_source: 'manual',
              catalog_offer_id: PARTNER_OFFER_ID,
              catalog_max_cap: 50,
            }),
          ],
        },
      );

      await svc.handleCron();

      const [audit] = auditRows(referralPayoutModel);
      expect(audit.source_net_cashback).toBe(50);
      expect(audit.bonus_amount).toBe(7.5);
    });

    it('given a partner purchase from before the Max cap cutoff > then no cap applies, exactly as the wallet pays it', async () => {
      const { svc, referralPayoutModel } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 50 }],
        { award: [purchase({ datetime_conversion: GRANDFATHERED })] },
      );

      await svc.handleCron();

      const [audit] = auditRows(referralPayoutModel);
      expect(audit.source_net_cashback).toBe(1400);
      expect(audit.bonus_amount).toBe(210);
    });

    it('given the nightly sweep retries a partner purchase > then it pays on the capped amount too', async () => {
      const { svc, referralPayoutModel } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 50 }],
        {
          owed: [
            purchase({
              _id: 'owed-partner',
              add_point: true,
              legacy_point_reconciliation_status: 'completed',
              referral_bonus_dispatch_status: 'pending',
              referral_bonus_dispatch_attempts: 1,
              referral_bonus_dispatch_percent: 15,
            }),
          ],
        },
      );

      await svc.handleCron();

      const [audit] = auditRows(referralPayoutModel);
      expect(audit.source_net_cashback).toBe(50);
      expect(audit.bonus_amount).toBe(7.5);
    });

    /*
     * Bonuses already paid stay as paid. A purchase whose bonus settled is
     * completed (`add_point: true`), so the award scan skips it, and the sweep
     * reads only 'pending' and 'failed' rows, so it is never priced again.
     */
    it('given a bonus already paid before the fix > then neither the award scan nor the sweep can select it again', async () => {
      const { svc } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 50 }],
        {},
      );

      await svc.handleCron();

      const filters = conversionModel.find.mock.calls.map(
        ([filter]: [Record<string, any>]) => filter,
      );
      const award = filters.find(
        (filter) =>
          filter && filter.referral_bonus_dispatch_status === undefined,
      );
      const sweep = filters.find(
        (filter) =>
          filter && filter.referral_bonus_dispatch_status !== undefined,
      );
      expect(award?.add_point).toEqual({ $ne: true });
      expect(sweep?.referral_bonus_dispatch_status).toEqual({
        $in: ['pending', 'failed'],
      });
    });

    /*
     * The shops read only prices a payout. When it fails, a partner bonus
     * fails closed — but only while payouts are on. Switched off or paused,
     * nobody is being paid, so the answer is 'disabled', which costs time and
     * never one of the eight tries. Failing there instead would let an
     * operator who pauses payouts during an offers outage come back to real
     * money marked permanently unpayable.
     */
    describe('when the shops read fails', () => {
      const offersReadFails = (offerModel: { find: jest.Mock }) =>
        offerModel.find.mockReturnValue({
          lean: jest.fn().mockRejectedValue(new Error('offers unavailable')),
        });

      const rows = () => ({
        award: [purchase({ _id: 'fresh-partner' })],
        owed: [
          purchase({
            _id: 'owed-partner',
            add_point: true,
            legacy_point_reconciliation_status: 'completed',
            referral_bonus_dispatch_status: 'pending',
            referral_bonus_dispatch_attempts: 3,
            referral_bonus_dispatch_percent: 15,
          }),
        ],
      });

      /**
       * The write that records what each bonus attempt came to — not the
       * completion write, which only marks the purchase owed.
       */
      const outcomeWrites = () =>
        conversionModel.updateOne.mock.calls
          .filter(
            ([, update]: [unknown, { $set?: Record<string, unknown> }]) =>
              update?.$set?.referral_bonus_dispatch_status !== undefined &&
              update.$set.add_point !== true,
          )
          .map(
            ([filter, update]: [{ _id?: unknown }, Record<string, any>]) => ({
              id: filter._id,
              update,
            }),
          );

      it.each([['paused by an operator', { paused: true }]])(
        'given payouts are %s > then every partner purchase answers disabled and spends no retry attempt',
        async (_label, gate) => {
          const referralProgramme = {
            ensureStartLine: jest.fn().mockResolvedValue(null),
            // #2586: the referral v2 start line runs in the same pass.
            ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
            rewardSettings: jest.fn().mockResolvedValue({
              ...REFERRAL_REWARD_DEFAULTS,
              referral_bonus_paused: gate.paused,
            }),
          };
          const { svc, offerModel, referralPayoutModel } = harness(
            [],
            rows(),
            referralProgramme,
          );
          offersReadFails(offerModel);

          await svc.handleCron();

          const writes = outcomeWrites();
          expect(writes.map(({ id }) => id).sort()).toEqual([
            'fresh-partner',
            'owed-partner',
          ]);
          for (const { update } of writes) {
            expect(update.$set.referral_bonus_dispatch_status).toBe('pending');
            expect(update.$set.referral_bonus_dispatch_last_error).toBe(
              undefined,
            );
            expect(update.$inc).toBeUndefined();
          }
          expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
        },
      );

      it('given payouts are on > then the partner bonus still fails closed: nothing paid, the attempt spent, the sweep comes back', async () => {
        const { svc, offerModel, referralPayoutModel } = harness([], rows());
        offersReadFails(offerModel);

        await svc.handleCron();

        const writes = outcomeWrites();
        expect(writes.map(({ id }) => id).sort()).toEqual([
          'fresh-partner',
          'owed-partner',
        ]);
        for (const { update } of writes) {
          expect(update.$set).toMatchObject({
            referral_bonus_dispatch_status: 'failed',
            referral_bonus_dispatch_last_error: 'OfferMaxCapIndexMissingError',
          });
          expect(update.$inc).toEqual({ referral_bonus_dispatch_attempts: 1 });
        }
        expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
      });
    });
  });
});

/**
 * The nightly scan had been paying nobody: it only considers conversions
 * stamped `ready`, which only a hand-run script ever writes, and its window
 * looked back ten days from the SHOPPING date while networks confirm weeks
 * later (audited 2026-09-18).
 *
 * Repairing both can make a backlog of genuinely-owed payments payable in one
 * night, so the repair is off unless asked for. These tests exist to prove that
 * merging it moved no money — a promise worth a test rather than a comment.
 */
describe('Point TasksService purchase payout repair', () => {
  const originalRepair = process.env.PURCHASE_PAYOUT_REPAIR;
  const originalCron = process.env.CRON_ENABLED;

  let service: TasksService;
  let pointService: {
    addPointsToUser: jest.Mock;
    hasOtherPurchaseCredit: jest.Mock;
  };
  let conversionModel: { find: jest.Mock; updateOne: jest.Mock };

  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    pointService = {
      addPointsToUser: jest.fn(),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    conversionModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    const bare = { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) };
    service = tasksServiceOver(
      pointService as never,
      conversionModel as never,
      bare as never,
      { findById: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      bare as never,
      { updateOne: jest.fn() } as never,
      { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      undefined,
      noCappedShops() as never,
    );
  });

  afterEach(() => {
    if (originalRepair === undefined) delete process.env.PURCHASE_PAYOUT_REPAIR;
    else process.env.PURCHASE_PAYOUT_REPAIR = originalRepair;
    if (originalCron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = originalCron;
  });

  it('given the repair is unset > then the scan is the one it always was, plus a purchase held for its member (#5602)', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    await service.handleCron();

    // The award scan plus the unsettled-bonus sweep. No repair pass ran.
    expect(conversionModel.find).toHaveBeenCalledTimes(2);
    const filter = conversionModel.find.mock.calls[0][0] as Record<string, any>;
    // The original shape: a top-level $or for identity and the plain
    // shopping-date window. #5602 adds one thing only: the window is OR-ed
    // with the held stamp, which only the writer's hold ever sets.
    expect(Array.isArray(filter.$or)).toBe(true);
    expect(filter.$or).toHaveLength(2);
    expect(filter.datetime_conversion).toBeUndefined();
    expect(filter.$and).toHaveLength(1);
    const [window, held] = filter.$and[0].$or as Record<string, any>[];
    expect(Object.keys(window)).toEqual(['datetime_conversion']);
    expect(window.datetime_conversion.$gte).toBeInstanceOf(Date);
    expect(window.datetime_conversion.$lt).toBeInstanceOf(Date);
    expect(held).toEqual({ purchase_points_held_at: { $exists: true } });
    expect(JSON.stringify(filter)).not.toContain('lifecycle_occurred_at');
  });

  it('given the repair is unset > then nothing is ever stamped payable', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    await service.handleCron();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('given report mode > then it looks for work but writes nothing', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
    // Only the repair pass sees the unstamped row. The award scan's own filter
    // demands `ready`, so in life it could never hand one back — and if it did,
    // the writer's identity fence would refuse to pay it.
    conversionModel.find
      .mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'c1',
            conversion_id: 991,
            source: 'involve',
            provider_account: 'default',
            payout: 1000,
          },
        ]),
      })
      .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });

    await service.handleCron();

    // The repair pass, the award scan, and the unsettled-bonus sweep.
    expect(conversionModel.find).toHaveBeenCalledTimes(3);
    // A payable purchase was found and deliberately not written.
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('given report mode > then the award scan is anchored on approval, not shopping', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
    await service.handleCron();

    const award = conversionModel.find.mock.calls[1][0] as Record<string, any>;
    expect(JSON.stringify(award)).toContain('lifecycle_occurred_at');
    // The identity clause must survive: a second top-level $or would drop it.
    const identity = award.$and[0].$or as Record<string, unknown>[];
    expect(identity).toHaveLength(2);
  });

  it('given apply > then a payable purchase is stamped, guarded against a race', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
    // Only the repair pass sees the unstamped row. The award scan's own filter
    // demands `ready`, so in life it could never hand one back — and if it did,
    // the writer's identity fence would refuse to pay it.
    conversionModel.find
      .mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'c1',
            conversion_id: 991,
            source: 'involve',
            provider_account: 'default',
            // A genuinely payable purchase: a member and a sale amount.
            user_id: '507f1f77bcf86cd799439011',
            sale_amount: 250,
            payout: 1000,
          },
        ]),
      })
      .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });

    await service.handleCron();

    expect(conversionModel.updateOne).toHaveBeenCalled();
    const [filter, update] = conversionModel.updateOne.mock.calls[0];
    // Paid and quarantined ride in the FILTER, so a row that changed between
    // the read and the write is not stamped anyway.
    expect(filter).toMatchObject({
      _id: 'c1',
      add_point: { $ne: true },
      legacy_point_reconciliation_status: { $ne: 'quarantined' },
    });
    expect(update.$set).toMatchObject({
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      // #3100 slice 3: the stamp carries the balance-only mark to the writer.
      legacy_point_balance_only: true,
    });
  });

  it('#3100 slice 3b > given apply > then the purchase the repair stamps is paid that night under purchase_balance_only, from the row as the repair wrote it', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
    const logged = silenceLogger('log');
    const MEMBER = '507f1f77bcf86cd799439011';
    const candidate = {
      _id: 'c1',
      conversion_id: 991,
      source: 'involve',
      provider_account: 'default',
      user_id: MEMBER,
      sale_amount: 250,
      payout: 1000,
    };
    /*
     * One stored row. Every conversion write lands on it, and the award scan
     * reads it back after the repair has written, as the database would. So
     * the mark has to travel through the repair's real write to reach the
     * writer: a stamp that drops it, or a scan that loses it, fails here.
     */
    const stored: Record<string, unknown> = { ...candidate };
    conversionModel.updateOne.mockImplementation(
      async (_filter: unknown, update: { $set?: Record<string, unknown> }) => {
        Object.assign(stored, update.$set ?? {});
        return { matchedCount: 1, modifiedCount: 1 };
      },
    );
    conversionModel.find
      .mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([{ ...candidate }]),
      })
      .mockReturnValueOnce({ lean: jest.fn(async () => [{ ...stored }]) });

    await expect(service.handleCron()).resolves.toBeUndefined();

    // The award scan (the second find) reads the whole row: a projection that
    // left out `legacy_point_balance_only` would pay this purchase as
    // `purchase`, and the fake above would not notice (the #4731 review F3).
    expect(conversionModel.find.mock.calls[1]).toHaveLength(1);
    expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
    expect(pointService.addPointsToUser).toHaveBeenCalledWith(
      MEMBER,
      250,
      991,
      'purchase_balance_only',
      'legacy:purchase:conversion:involve:default:991',
    );
    expect(stored).toMatchObject({
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
      legacy_point_amount: 250,
      legacy_point_balance_only: true,
    });
    expect(logged).toHaveBeenCalledWith(
      'Purchase payout award: paid=1 points=250 skipped=none failed=0',
    );
  });

  describe('#3100: the repair refuses what the writer would refuse', () => {
    const MEMBER = '507f1f77bcf86cd799439011';
    const OTHER_MEMBER = '507f1f77bcf86cd799439012';

    /** One candidate each: a clean purchase, one the retired job paid, a guest click, and one with no conversion id. */
    const fourCandidates = () => [
      {
        _id: 'clean',
        conversion_id: 1001,
        source: 'involve',
        provider_account: 'default',
        user_id: MEMBER,
        currency: 'THB',
        sale_amount: 250,
        payout: 100,
      },
      {
        _id: 'legacy',
        conversion_id: 1002,
        source: 'involve',
        provider_account: 'default',
        user_id: OTHER_MEMBER,
        currency: 'THB',
        sale_amount: 250,
        payout: 100,
      },
      {
        _id: 'guest',
        conversion_id: 1003,
        source: 'involve',
        provider_account: 'default',
        aff_sub1: 'user_id:guest',
        currency: 'THB',
        sale_amount: 250,
        payout: 100,
      },
      {
        _id: 'no-id',
        source: 'involve',
        provider_account: 'default',
        user_id: MEMBER,
        currency: 'THB',
        sale_amount: 250,
        payout: 100,
      },
    ];

    const arrangeFourCandidates = () => {
      pointService.hasOtherPurchaseCredit.mockImplementation(
        async (_userId: string, conversionId: number) => conversionId === 1002,
      );
      conversionModel.find
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(fourCandidates()),
        })
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });
    };

    it('given apply > then only the clean purchase is stamped, the other three are refused and counted, and the pass does not throw', async () => {
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      const logged = silenceLogger('log');
      arrangeFourCandidates();

      await expect(service.handleCron()).resolves.toBeUndefined();

      expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, write] = conversionModel.updateOne.mock.calls[0];
      expect(filter).toMatchObject({ _id: 'clean' });
      expect(write.$set).toMatchObject({
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_balance_only: true,
      });
      expect(logged).toHaveBeenCalledWith(
        'Purchase payout repair (apply): made payable=1 skipped=legacy_point_exists=1 guest=1 no_conversion_identity=1',
      );
    });

    it('given report mode > then nothing is written and the report counts the same refusals', async () => {
      process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
      const logged = silenceLogger('log');
      silenceLogger('warn');
      arrangeFourCandidates();

      await expect(service.handleCron()).resolves.toBeUndefined();

      expect(conversionModel.updateOne).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith(
        'Purchase payout repair (dry): made payable=1 skipped=legacy_point_exists=1 guest=1 no_conversion_identity=1',
      );
    });

    it('#3100 slice 3 > given report mode > then a second repair line gives the points the stamped purchases would credit, and counts USD purchases priced at award time', async () => {
      process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
      const logged = silenceLogger('log');
      silenceLogger('warn');
      pointService.hasOtherPurchaseCredit.mockImplementation(
        async (_userId: string, conversionId: number) => conversionId === 1002,
      );
      const [clean, legacy] = fourCandidates();
      conversionModel.find
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue([
            clean,
            legacy,
            {
              _id: 'usd',
              conversion_id: 1005,
              source: 'involve',
              provider_account: 'default',
              user_id: MEMBER,
              currency: 'USD',
              sale_amount: 10,
              payout: 100,
            },
          ]),
        })
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });

      await expect(service.handleCron()).resolves.toBeUndefined();

      expect(logged).toHaveBeenCalledWith(
        'Purchase payout repair (dry): made payable=2 skipped=legacy_point_exists=1',
      );
      expect(logged).toHaveBeenCalledWith(
        'Purchase payout repair (dry): payable points=250 usd_unpriced=1 (balance only)',
      );
    });

    it('given apply and a ledger read that fails for one of two clean purchases > then the other is still stamped, the repair line counts error=1, and the pass fails at the end', async () => {
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      const logged = silenceLogger('log');
      silenceLogger('error');
      pointService.hasOtherPurchaseCredit.mockImplementation(
        async (_userId: string, conversionId: number) => {
          if (conversionId === 1201) throw new Error('ledger read failed');
          return false;
        },
      );
      const clean = (id: string, conversionId: number) => ({
        _id: id,
        conversion_id: conversionId,
        source: 'involve',
        provider_account: 'default',
        user_id: MEMBER,
        currency: 'THB',
        sale_amount: 250,
        payout: 100,
      });
      conversionModel.find
        .mockReturnValueOnce({
          lean: jest
            .fn()
            .mockResolvedValue([
              clean('unreadable', 1201),
              clean('readable', 1202),
            ]),
        })
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });

      await expect(service.handleCron()).rejects.toThrow(
        'could not be planned',
      );

      expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, write] = conversionModel.updateOne.mock.calls[0];
      expect(filter).toMatchObject({ _id: 'readable' });
      expect(write.$set).toMatchObject({
        legacy_point_reconciliation_status: 'ready',
      });
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('error=1'));
    });

    it('given apply and the whole candidate query fails > then the award still pays the ready purchase, the sweep still runs, and the pass fails at the end', async () => {
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      const logged = silenceLogger('log');
      silenceLogger('error');
      conversionModel.find
        .mockReturnValueOnce({
          lean: jest
            .fn()
            .mockRejectedValue(new Error('candidate query failed')),
        })
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue([
            {
              _id: 'ready-row',
              conversion_id: 1301,
              source: 'involve',
              provider_account: 'default',
              user_id: MEMBER,
              currency: 'THB',
              sale_amount: 250,
              payout: 100,
              legacy_point_reconciliation_status: 'ready',
              legacy_point_reconciliation_version: 1,
              legacy_point_payout_key:
                'legacy:purchase:conversion:involve:default:1301',
              legacy_point_amount: 250,
            },
          ]),
        });

      await expect(service.handleCron()).rejects.toThrow(
        'could not be planned',
      );

      expect(pointService.addPointsToUser).toHaveBeenCalledWith(
        MEMBER,
        250,
        1301,
        undefined,
        'legacy:purchase:conversion:involve:default:1301',
      );
      expect(logged).toHaveBeenCalledWith(
        'Purchase payout award: paid=1 points=250 skipped=none failed=0',
      );
      // The repair query, the award scan, and the unsettled-bonus sweep.
      expect(conversionModel.find).toHaveBeenCalledTimes(3);
    });
  });
});

/*
 * #3484: the admin "Payouts: On hold" toggle (`referral_bonus_paused`) holds the
 * nightly settle step too, because promoting a pending bonus is the moment it is
 * paid. Every service here is built with its FULL argument list: the programme
 * service is the tenth argument and @Optional(), and the fixtures above stop
 * before it, so a test built like them could never see the hold.
 */
describe('the referral bonus settle step obeys the payouts hold (#3484)', () => {
  const originalSettle = process.env.REFERRAL_BONUS_SETTLE_ENABLED;
  const originalCron = process.env.CRON_ENABLED;
  const originalRepair = process.env.PURCHASE_PAYOUT_REPAIR;
  const FRIEND_KEY = 'legacy:purchase:conversion:involve:default:701';
  const BONUS_KEY = `referral:bonus:v1:source:${FRIEND_KEY}`;
  const HOLD_UNREADABLE =
    'Referral bonus settle: the payouts hold could not be read, so nothing was settled; see the log line above.';
  // A bonus minted pending after the partner-paid cut-over.
  const pendingBonus = {
    _id: 'bonus-701',
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'pending',
    referral_bonus_payout_key: BONUS_KEY,
    referral_bonus_source_conversion_id: 701,
    user_id: '507f1f77bcf86cd799439022',
    payout: 15,
    currency: 'THB',
    datetime_conversion: new Date('2026-10-28T03:00:00.000Z'),
  };
  // Its friend's order: approved and paid by Involve, so tonight's settle step
  // would promote the bonus.
  const paidFriendOrder = {
    _id: 'friend-701',
    conversion_id: 701,
    legacy_point_payout_key: FRIEND_KEY,
    source: 'involve',
    conversion_status: 'approved',
    partner_status: 'paid',
    partner_paid_at: new Date('2026-10-28T05:00:00.000Z'),
  };

  let conversionModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
    updateMany: jest.Mock;
  };
  let referralPayoutModel: { find: jest.Mock; updateOne: jest.Mock };
  let notifications: { dispatch: jest.Mock };

  beforeEach(() => {
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    delete process.env.CRON_ENABLED;
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    conversionModel = {
      // The settle step's two reads answer with the bonus and its friend's
      // order. Every other read of the nightly pass finds nothing to do.
      find: jest.fn().mockImplementation((filter: any) => ({
        lean: jest
          .fn()
          .mockResolvedValue(
            filter?.offer_name === 'referral_bonus_conversion' &&
              filter?.conversion_status === 'pending'
              ? [pendingBonus]
              : filter?.conversion_id?.$in
                ? [paidFriendOrder]
                : [],
          ),
      })),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };
    referralPayoutModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
  });

  afterEach(() => {
    if (originalSettle === undefined)
      delete process.env.REFERRAL_BONUS_SETTLE_ENABLED;
    else process.env.REFERRAL_BONUS_SETTLE_ENABLED = originalSettle;
    if (originalCron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = originalCron;
    if (originalRepair === undefined) delete process.env.PURCHASE_PAYOUT_REPAIR;
    else process.env.PURCHASE_PAYOUT_REPAIR = originalRepair;
  });

  /** The service with every constructor argument; the programme is the tenth. */
  function serviceWith(referralProgramme: unknown): TasksService {
    return tasksServiceOver(
      {
        addPointsToUser: jest.fn().mockResolvedValue({}),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      } as never,
      conversionModel as never,
      { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      { findById: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      referralPayoutModel as never,
      notifications as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      referralProgramme as never,
      noCappedShops() as never,
    );
  }

  function programmeWith(rewardSettings: jest.Mock) {
    return {
      ensureStartLine: jest.fn().mockResolvedValue(null),
      ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
      rewardSettings,
    };
  }

  const settingsWith = (paused: boolean) =>
    jest.fn().mockResolvedValue({
      ...REFERRAL_REWARD_DEFAULTS,
      referral_bonus_paused: paused,
    });

  /** Writes to the bonus row: a promotion or a void is a compare-and-set on it. */
  const bonusWrites = () =>
    conversionModel.updateOne.mock.calls.filter(
      ([filter]: any[]) => filter?._id === 'bonus-701',
    );
  /** The settle step's reads: its slot repair and its pending page. */
  const settleReads = () =>
    conversionModel.find.mock.calls.filter(
      ([filter]: any[]) => filter?.offer_name === 'referral_bonus_conversion',
    );
  const creditNotices = () =>
    notifications.dispatch.mock.calls.filter(
      ([input]: any[]) => input?.event === 'referral.bonus_credited',
    );
  /** The lines one logger spy received about the settle step. */
  const settleLines = (spy: jest.SpyInstance) =>
    spy.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.startsWith('Referral bonus settle'));

  // T1
  it('given payouts on hold and the switch at 1 > then the settle step reads nothing, writes nothing, sends no notice and logs one line', async () => {
    const warned = silenceLogger('warn');
    const logged = silenceLogger('log');
    const rewardSettings = settingsWith(true);

    await expect(
      serviceWith(programmeWith(rewardSettings)).handleCron(),
    ).resolves.toBeUndefined();

    expect(bonusWrites()).toEqual([]);
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    expect(creditNotices()).toEqual([]);
    expect(settleReads()).toEqual([]);
    expect(settleLines(warned)).toEqual([
      'Referral bonus settle (apply) skipped: payouts are on hold.',
    ]);
    expect(settleLines(logged)).toEqual([]);
    expect(rewardSettings).toHaveBeenCalledTimes(1);
  });

  // T2
  it('given payouts on hold and the switch at dry-run > then the dry run is skipped with the same one line', async () => {
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = 'dry-run';
    const warned = silenceLogger('warn');
    const logged = silenceLogger('log');

    await serviceWith(programmeWith(settingsWith(true))).handleCron();

    expect(settleReads()).toEqual([]);
    expect(settleLines(warned)).toEqual([
      'Referral bonus settle (dry-run) skipped: payouts are on hold.',
    ]);
    expect(settleLines(logged)).toEqual([]);
  });

  // T3
  it('given the payouts hold cannot be read > then the settle step is skipped, only the error kind is logged, and the run fails after everything else ran', async () => {
    const errored = silenceLogger('error');
    silenceLogger('warn');
    silenceLogger('log');
    const rewardSettings = jest
      .fn()
      .mockRejectedValue(
        new TypeError('programme read failed for 507f1f77bcf86cd799439022'),
      );

    await expect(
      serviceWith(programmeWith(rewardSettings)).handleCron(),
    ).rejects.toThrow(HOLD_UNREADABLE);

    expect(bonusWrites()).toEqual([]);
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    expect(settleReads()).toEqual([]);
    expect(settleLines(errored)).toEqual([
      'Referral bonus settle (apply) skipped: the payouts hold could not be read (TypeError).',
    ]);
    // The error's text can carry member data, so it never reaches the log.
    expect(JSON.stringify(errored.mock.calls)).not.toContain(
      '507f1f77bcf86cd799439022',
    );
  });

  // T4 (PIN: passes on main)
  it('given payouts running > then the partner-paid bonus is promoted and announced as before', async () => {
    const logged = silenceLogger('log');
    silenceLogger('warn');

    await serviceWith(programmeWith(settingsWith(false))).handleCron();

    expect(bonusWrites()).toEqual([
      [
        { _id: 'bonus-701', conversion_status: 'pending' },
        {
          $set: {
            conversion_status: 'approved',
            referral_bonus_settled_at: expect.any(Date),
          },
        },
      ],
    ]);
    expect(creditNotices()).toHaveLength(1);
    expect(settleLines(logged)).toEqual([
      'Referral bonus settle (apply): scanned=1 promoted=1 voided=0 waiting=0 unmatched=0 lost=0 repaired=0 failed=0 capped=false would_promote=0 would_void=0',
    ]);
  });

  // T5 (PIN: passes on main)
  it('given the settle switch off > then the hold is never read and the settle step logs nothing', async () => {
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '0';
    const warned = silenceLogger('warn');
    const logged = silenceLogger('log');
    const rewardSettings = settingsWith(true);

    await serviceWith(programmeWith(rewardSettings)).handleCron();

    expect(rewardSettings).not.toHaveBeenCalled();
    expect(settleReads()).toEqual([]);
    expect(settleLines(warned)).toEqual([]);
    expect(settleLines(logged)).toEqual([]);
  });

  // T6 (PIN: passes on main)
  it('given a composition without the programme service > then the hold reads as running, as the mint reads it', async () => {
    silenceLogger('log');
    silenceLogger('warn');

    await serviceWith(undefined).handleCron();

    expect(bonusWrites()).toHaveLength(1);
  });

  // T7 (PIN: passes on main)
  it('given a purchase repair that could not be planned and a hold that cannot be read > then the run fails with the purchase error, and the settle step stays skipped', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
    const errored = silenceLogger('error');
    silenceLogger('warn');
    silenceLogger('log');
    // The repair's candidate query is the nightly pass's first read.
    conversionModel.find.mockImplementationOnce(() => ({
      lean: jest.fn().mockRejectedValue(new Error('candidate query failed')),
    }));
    const rewardSettings = jest
      .fn()
      .mockRejectedValue(new TypeError('programme read failed'));

    // Both failures are owed tonight: the purchase one is thrown, and the hold
    // one is still logged.
    await expect(
      serviceWith(programmeWith(rewardSettings)).handleCron(),
    ).rejects.toThrow(
      'Purchase payout: 0 purchase(s) failed and 1 could not be planned; see the log lines above.',
    );
    expect(bonusWrites()).toEqual([]);
    expect(settleReads()).toEqual([]);
    expect(settleLines(errored)).toEqual([
      'Referral bonus settle (apply) skipped: the payouts hold could not be read (TypeError).',
    ]);
  });
});

/*
 * 18B (#4812): the nightly referral bonus clawback runs right after the settle
 * step, obeys the payouts hold, and fails the run last. Every constructor
 * argument is passed: the wallet adjustment model is the twelfth, @Optional().
 */
describe('the referral bonus clawback step (#4812)', () => {
  const names = [
    'REFERRAL_BONUS_CLAWBACK_ENABLED',
    'REFERRAL_BONUS_SETTLE_ENABLED',
    'CRON_ENABLED',
    'PURCHASE_PAYOUT_REPAIR',
  ];
  const saved = names.map((name) => [name, process.env[name]] as const);
  const FRIEND_KEY = 'legacy:purchase:conversion:involve:default:701';
  const BONUS_KEY = `referral:bonus:v1:source:${FRIEND_KEY}`;
  const INVITER_ID = '507f1f77bcf86cd799439022';
  const paidBonus = {
    _id: 'bonus-701',
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'approved',
    referral_bonus_payout_key: BONUS_KEY,
    referral_bonus_source_conversion_id: 701,
    user_id: INVITER_ID,
    payout: 15,
    currency: 'THB',
    datetime_conversion: new Date('2026-10-29T03:00:00.000Z'),
  };
  const rejectedOrder = {
    _id: 'order-701',
    conversion_id: 701,
    legacy_point_payout_key: FRIEND_KEY,
    source: 'involve',
    conversion_status: 'rejected',
  };
  const leanOf = (value: unknown) => ({
    lean: jest.fn().mockResolvedValue(value),
  });
  let conversionModel: Record<string, jest.Mock>;
  let referralPayoutModel: Record<string, jest.Mock>;
  let adjustments: Record<string, jest.Mock>;

  beforeEach(() => {
    process.env.REFERRAL_BONUS_CLAWBACK_ENABLED = '1';
    for (const name of names.slice(1)) delete process.env[name];
    conversionModel = {
      // The take-back page answers with the paid bonus, the friend read with its
      // rejected order; every other read of the nightly pass finds nothing.
      find: jest
        .fn()
        .mockImplementation((filter: any) =>
          leanOf(
            filter?.referral_bonus_reversal_open_at?.$not
              ? [paidBonus]
              : filter?.conversion_id?.$in
                ? [rejectedOrder]
                : [],
          ),
        ),
      // #5862 R-L3: the take-back pass reads its candidates through an
      // aggregation; the paid bonus of the rejected order is one.
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([paidBonus]),
      }),
      findOne: jest.fn().mockReturnValue(leanOf(null)),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };
    referralPayoutModel = {
      find: jest.fn().mockReturnValue(leanOf([])),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    adjustments = {
      find: jest.fn().mockReturnValue(leanOf([])),
      // #5862 L-7: the unfinished take-back line read is an aggregation;
      // no line a crash left.
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
      findOne: jest.fn().mockReturnValue(leanOf(null)),
      create: jest.fn().mockResolvedValue({}),
    };
  });
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const serviceWith = (
    programme: unknown,
    store: unknown,
    notifications: unknown = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    },
  ) =>
    tasksServiceOver(
      {
        addPointsToUser: jest.fn().mockResolvedValue({}),
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      } as never,
      conversionModel as never,
      { findOne: jest.fn().mockReturnValue(leanOf(null)) } as never,
      { findById: jest.fn().mockReturnValue(leanOf(null)) } as never,
      { findOne: jest.fn().mockReturnValue(leanOf(null)) } as never,
      referralPayoutModel as never,
      notifications as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      programme as never,
      noCappedShops() as never,
      store as never,
    );
  const programmeWith = (rewardSettings: jest.Mock) => ({
    ensureStartLine: jest.fn().mockResolvedValue(null),
    ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
    rewardSettings,
  });
  const settingsWith = (paused: boolean) =>
    jest.fn().mockResolvedValue({
      ...REFERRAL_REWARD_DEFAULTS,
      referral_bonus_paused: paused,
    });
  /** The step's page reads: the give-back filter carries the marker field, and the take-back candidates are an aggregation (#5862 R-L3). */
  const clawbackReads = () => [
    ...conversionModel.find.mock.calls.filter(
      ([filter]: any[]) =>
        filter && 'referral_bonus_reversal_open_at' in filter,
    ),
    ...conversionModel.aggregate.mock.calls,
  ];
  const clawbackLines = (spy: jest.SpyInstance) =>
    spy.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.startsWith('Referral bonus clawback'));
  const LINE = (mode: string, counts: string) =>
    `Referral bonus clawback (${mode}): scanned=1 ${counts} capped=false would_take_back=0 would_restore=0 notify_failed=0`;

  it('W1 given the switch at 1 and payouts running > then the paid bonus of a rejected friend order is taken back, and one line is logged', async () => {
    const logged = silenceLogger('log');
    silenceLogger('warn');
    await expect(
      serviceWith(programmeWith(settingsWith(false)), adjustments).handleCron(),
    ).resolves.toBeUndefined();
    expect(adjustments.create).toHaveBeenCalledTimes(1);
    expect(adjustments.create.mock.calls[0][0]).toMatchObject({
      type: 'debit',
      amount: 15,
      currency: 'THB',
      admin_id: 'system:referral-bonus-reversal',
      idempotency_key: 'referral-bonus-reversal:bonus-701:1:take_back',
      partner_reversal: {
        kind: 'take_back',
        subject: 'referral_bonus',
        bonus_conversion_object_id: 'bonus-701',
        conversion_object_id: 'order-701',
        episode: 1,
      },
    });
    expect(String(adjustments.create.mock.calls[0][0].user_id)).toBe(
      INVITER_ID,
    );
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'bonus-701' }),
      {
        $set: {
          referral_bonus_reversal_open_at: expect.any(Date),
          referral_bonus_reversal_count: 1,
          referral_bonus_reversal_final_at: expect.any(Date),
        },
      },
    );
    expect(referralPayoutModel.updateOne).toHaveBeenCalledWith(
      { idempotency_key: BONUS_KEY, voided_at: null },
      { $set: { voided_at: expect.any(Date) } },
    );
    expect(clawbackLines(logged)).toEqual([
      LINE(
        'apply',
        'took_back=1 restored=0 slots_freed=1 waiting=0 unmatched=0 skipped=0 lost=0 failed=0',
      ),
    ]);
  });

  it('W2 given payouts on hold > then the step reads and writes nothing and logs one line', async () => {
    const warned = silenceLogger('warn');
    const logged = silenceLogger('log');
    const rewardSettings = settingsWith(true);
    await serviceWith(programmeWith(rewardSettings), adjustments).handleCron();
    expect(adjustments.create).not.toHaveBeenCalled();
    expect(clawbackReads()).toEqual([]);
    expect(clawbackLines(warned)).toEqual([
      'Referral bonus clawback (apply) skipped: payouts are on hold.',
    ]);
    expect(clawbackLines(logged)).toEqual([]);
    expect(rewardSettings).toHaveBeenCalledTimes(1);
  });

  it('W3 given a hold that cannot be read > then the step is skipped, only the error kind is logged, and the run fails last', async () => {
    const errored = silenceLogger('error');
    silenceLogger('warn');
    silenceLogger('log');
    const rewardSettings = jest
      .fn()
      .mockRejectedValue(
        new TypeError(`programme read failed for ${INVITER_ID}`),
      );
    await expect(
      serviceWith(programmeWith(rewardSettings), adjustments).handleCron(),
    ).rejects.toThrow(
      'Referral bonus clawback: the payouts hold could not be read, so nothing was taken back or given back; see the log line above.',
    );
    expect(clawbackReads()).toEqual([]);
    expect(clawbackLines(errored)).toEqual([
      'Referral bonus clawback (apply) skipped: the payouts hold could not be read (TypeError).',
    ]);
    expect(JSON.stringify(errored.mock.calls)).not.toContain(INVITER_ID);
  });

  it('W4 given the switch unset > then the step only gives back, and logs restores-only', async () => {
    delete process.env.REFERRAL_BONUS_CLAWBACK_ENABLED;
    const logged = silenceLogger('log');
    silenceLogger('warn');
    await serviceWith(
      programmeWith(settingsWith(false)),
      adjustments,
    ).handleCron();
    expect([
      adjustments.create.mock.calls.length,
      referralPayoutModel.updateOne.mock.calls.length,
    ]).toEqual([0, 0]);
    expect(clawbackLines(logged)).toEqual([
      LINE(
        'restores-only',
        'took_back=0 restored=0 slots_freed=0 waiting=0 unmatched=0 skipped=0 lost=0 failed=0',
      ),
    ]);
  });

  it('W5 given no wallet adjustment model > then the step only warns that it is not wired, and reads no hold', async () => {
    const warned = silenceLogger('warn');
    silenceLogger('log');
    const rewardSettings = settingsWith(false);
    await serviceWith(programmeWith(rewardSettings), undefined).handleCron();
    expect(clawbackLines(warned)).toEqual([
      'Referral bonus clawback (apply) skipped: the wallet adjustment store is not wired.',
    ]);
    expect(rewardSettings).not.toHaveBeenCalled();
    expect(clawbackReads()).toEqual([]);
  });

  it('W6 given a take-back that throws > then the run fails after everything else, with the clawback error', async () => {
    silenceLogger('error');
    silenceLogger('warn');
    const logged = silenceLogger('log');
    adjustments.create.mockRejectedValue(new TypeError('write failed'));
    await expect(
      serviceWith(programmeWith(settingsWith(false)), adjustments).handleCron(),
    ).rejects.toThrow(
      'Referral bonus clawback: 1 bonus(es) or page(s) could not be handled; see the log lines above.',
    );
    expect(clawbackLines(logged)[0]).toContain(' failed=1 ');
  });

  it('W7 given both steps on and a hold that cannot be read > then the settle error is thrown first and both are logged', async () => {
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    const errored = silenceLogger('error');
    silenceLogger('warn');
    silenceLogger('log');
    await expect(
      serviceWith(
        programmeWith(
          jest.fn().mockRejectedValue(new TypeError('read failed')),
        ),
        adjustments,
      ).handleCron(),
    ).rejects.toThrow(
      'Referral bonus settle: the payouts hold could not be read, so nothing was settled; see the log line above.',
    );
    expect(
      errored.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('hold could not be read')),
    ).toEqual([
      'Referral bonus settle (apply) skipped: the payouts hold could not be read (TypeError).',
      'Referral bonus clawback (apply) skipped: the payouts hold could not be read (TypeError).',
    ]);
  });

  it('W8 given a take-back written tonight > then the inviter is sent one referral.bonus_taken_back notice, keyed by the line', async () => {
    silenceLogger('log');
    silenceLogger('warn');
    const notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    await serviceWith(
      programmeWith(settingsWith(false)),
      adjustments,
      notifications,
    ).handleCron();
    expect(
      notifications.dispatch.mock.calls.filter(([input]: any[]) =>
        String(input?.event).startsWith('referral.bonus_'),
      ),
    ).toEqual([
      [
        {
          userId: INVITER_ID,
          event: 'referral.bonus_taken_back',
          occurrenceId: 'referral-bonus-reversal:bonus-701:1:take_back',
          vars: { amount: '15.00', currency: 'THB', reference: '701' },
        },
      ],
    ]);
  });
});

/**
 * #6403: one daily points run at a time (daily-points-run-fence.ts), on the
 * point TasksService with a stand-in lease store. The real store, both trees
 * and the race are in tasksService.overlap.mongo.spec.ts; these run in CI.
 */
describe('one daily points run at a time (#6403)', () => {
  const SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
  const PINNED = [
    SWITCH,
    'CRON_ENABLED',
    'PURCHASE_PAYOUT_REPAIR',
    'REFERRAL_BONUS_SETTLE_ENABLED',
    'REFERRAL_BONUS_CLAWBACK_ENABLED',
  ];
  const saved = new Map(PINNED.map((key) => [key, process.env[key]]));

  beforeEach(() => {
    for (const key of PINNED) delete process.env[key];
  });
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.useRealTimers();
  });

  /** A query that answers `rows` however it is chained. */
  const query = (rows: unknown) => {
    const chain: Record<string, unknown> = {
      lean: () =>
        rows instanceof Promise ? rows : Promise.resolve(rows ?? []),
    };
    for (const step of ['sort', 'limit', 'select', 'skip', 'hint']) {
      chain[step] = () => chain;
    }
    return chain;
  };

  /** A completed purchase whose inviter bonus the sweep still owes. */
  const owedPurchase = {
    _id: 'owed-1',
    conversion_id: 811,
    source: 'involve',
    user_id: '507f1f77bcf86cd799439011',
    payout: 100,
    currency: 'THB',
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:811',
    referral_bonus_dispatch_status: 'pending',
    referral_bonus_dispatch_attempts: 2,
  };

  /** A purchase the writer pays, as in the first describe of this file. */
  const readyPurchase = (id: string, conversionId: number) => ({
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    user_id: { toString: () => '507f1f77bcf86cd799439011' },
    sale_amount: 250.9,
    payout: 100,
    currency: 'THB',
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: `legacy:purchase:conversion:involve:default:${conversionId}`,
    legacy_point_amount: 250,
  });

  function stubLeases() {
    const lease = new Lease('point:daily-points:v1', 'token-1', 60_000);
    return {
      lease,
      leases: {
        acquire: jest.fn(async (): Promise<Lease | null> => lease),
        renew: jest.fn(async (): Promise<boolean> => true),
        release: jest.fn(async (): Promise<boolean> => true),
      },
    };
  }

  function build(
    options: {
      leases?: unknown;
      flowHealth?: unknown;
      purchases?: Record<string, unknown>[];
      walletAdjustmentModel?: unknown;
    } = {},
  ) {
    const pointService = {
      addPointsToUser: jest.fn().mockResolvedValue({}),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const conversionModel = {
      find: jest.fn((filter: Record<string, unknown>) => ({
        lean: jest
          .fn()
          .mockResolvedValue(
            filter?.legacy_point_reconciliation_status === 'ready'
              ? (options.purchases ?? [])
              : [],
          ),
      })),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    const userModel = {
      findById: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    const service = tasksServiceOver(
      pointService as never,
      conversionModel as never,
      { findOne: jest.fn() } as never,
      userModel as never,
      { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      { updateOne: jest.fn(), countDocuments: jest.fn() } as never,
      { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      options.flowHealth as never,
      undefined,
      noCappedShops() as never,
      options.walletAdjustmentModel as never,
      options.leases as never,
    );
    return { service, pointService, conversionModel, userModel };
  }

  it('with the switch unset, runs as before and never calls the lease store', async () => {
    delete process.env[SWITCH];
    silenceLogger('log');
    const { leases } = stubLeases();
    const { service, conversionModel } = build({ leases });

    await service.handleCron();

    expect(conversionModel.find).toHaveBeenCalled();
    expect([
      leases.acquire.mock.calls.length,
      leases.renew.mock.calls.length,
      leases.release.mock.calls.length,
    ]).toEqual([0, 0, 0]);
  });

  it('with the switch on and no lease store wired, refuses the run with a logged error and reads nothing', async () => {
    process.env[SWITCH] = '1';
    const errored = silenceLogger('error');
    const { service, conversionModel } = build();

    await expect(service.handleCron()).rejects.toThrow(
      'Daily points run refused: DAILY_POINTS_FENCE_ENABLED=1 but no lease store is wired, so the run would not be fenced.',
    );

    expect(conversionModel.find).not.toHaveBeenCalled();
    expect(errored.mock.calls).toEqual([
      [
        'Daily points run refused: DAILY_POINTS_FENCE_ENABLED=1 but no lease store is wired, so the run would not be fenced.',
      ],
    ]);
  });

  it('with the switch on, answers a manual run that meets another one with 409 and reads nothing', async () => {
    process.env[SWITCH] = '1';
    const { leases } = stubLeases();
    leases.acquire.mockResolvedValue(null);
    const { service, conversionModel } = build({ leases });

    const refusal = await service.handleCron().catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toEqual({
      code: 'DAILY_POINTS_RUN_IN_PROGRESS',
      message:
        'A daily points run is already in progress. Nothing was run. Try again when it has finished.',
    });
    expect(leases.acquire.mock.calls).toEqual([
      ['point:daily-points:v1', 60_000],
    ]);
    expect(conversionModel.find).not.toHaveBeenCalled();
  });

  it('with the switch on, releases the lease when the run throws, and throws the error of the run', async () => {
    process.env[SWITCH] = '1';
    const { lease, leases } = stubLeases();
    const { service, conversionModel } = build({ leases });
    const storeDown = new Error('store down');
    conversionModel.find.mockReturnValue({
      lean: jest.fn().mockRejectedValue(storeDown),
    });

    await expect(service.handleCron()).rejects.toBe(storeDown);

    expect(leases.release.mock.calls).toEqual([[lease]]);
  });

  it('with the switch on, the scheduled run waits for a run in progress instead of refusing, and records the night', async () => {
    process.env[SWITCH] = '1';
    delete process.env.CRON_ENABLED;
    jest.useFakeTimers();
    silenceLogger('log');
    const warned = silenceLogger('warn');
    const { lease, leases } = stubLeases();
    leases.acquire.mockResolvedValueOnce(null).mockResolvedValueOnce(lease);
    const flowHealth = {
      record: jest.fn((_flow: string, work: () => Promise<unknown>) => work()),
    };
    const { service, conversionModel } = build({ leases, flowHealth });

    const night = service.scheduledHandleCron();
    await jest.advanceTimersByTimeAsync(15_000);
    await night;

    expect(flowHealth.record.mock.calls.map(([flow]) => flow)).toEqual([
      'daily_points',
    ]);
    expect(leases.acquire).toHaveBeenCalledTimes(2);
    expect(conversionModel.find).toHaveBeenCalled();
    expect(
      warned.mock.calls.filter(([line]) =>
        String(line).startsWith('Daily points'),
      ),
    ).toEqual([
      [
        'Daily points cron: another run holds the lease (point:daily-points:v1). Trying again every 15 s for up to 30 min.',
      ],
    ]);
  });

  it('with the switch on, a refused renewal stops the run before its next purchase, outside the catch of each purchase', async () => {
    process.env[SWITCH] = '1';
    jest.useFakeTimers();
    silenceLogger('log');
    silenceLogger('warn');
    const errored = silenceLogger('error');
    const { leases } = stubLeases();
    leases.renew.mockResolvedValue(false);
    const { service, pointService, conversionModel } = build({
      leases,
      purchases: [readyPurchase('first', 801), readyPurchase('second', 802)],
    });
    let releaseFirst: () => void = () => undefined;
    pointService.addPointsToUser.mockImplementationOnce(
      () =>
        new Promise((resume) => {
          releaseFirst = () => resume({});
        }),
    );

    const outcome = service.handleCron().catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(15_000);
    releaseFirst();

    expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
    expect(
      pointService.addPointsToUser.mock.calls.map((call) => call[2]),
    ).toEqual([801]);
    // #6795 review, Low 1: the run stopped outside each purchase's catch, so
    // the sweep never scanned (the one read is the award's), and no purchase
    // was logged as failed (only the per-purchase catch writes that line).
    expect(conversionModel.find).toHaveBeenCalledTimes(1);
    expect(
      errored.mock.calls.filter(([line]) =>
        String(line).startsWith('Purchase payout failed'),
      ),
    ).toEqual([]);
  });

  it('with the switch on, a refused renewal in the payout repair stops the run before its next candidate, and the repair is not logged as failed', async () => {
    process.env[SWITCH] = '1';
    process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
    jest.useFakeTimers();
    silenceLogger('log');
    silenceLogger('warn');
    const errored = silenceLogger('error');
    const { leases } = stubLeases();
    leases.renew.mockResolvedValue(false);
    const { service, pointService, conversionModel } = build({ leases });
    const candidate = (id: string, conversionId: number) => ({
      _id: id,
      conversion_id: conversionId,
      source: 'involve',
      provider_account: 'default',
      user_id: '507f1f77bcf86cd799439011',
      sale_amount: 250,
      payout: 1000,
    });
    conversionModel.find.mockReturnValueOnce(
      query([candidate('c1', 991), candidate('c2', 992)]) as never,
    );
    let resume: () => void = () => undefined;
    pointService.hasOtherPurchaseCredit.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resume = () => done(false);
        }),
    );

    const outcome = service.handleCron().catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(15_000);
    resume();

    expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
    // The second candidate was never planned, and the award never scanned.
    expect(pointService.hasOtherPurchaseCredit).toHaveBeenCalledTimes(1);
    expect(conversionModel.find).toHaveBeenCalledTimes(1);
    expect(
      errored.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes('repair')),
    ).toEqual([]);
  });

  it('with the switch on, a renewal refused during the sweep stops it before its next owed bonus', async () => {
    process.env[SWITCH] = '1';
    jest.useFakeTimers();
    silenceLogger('log');
    silenceLogger('warn');
    silenceLogger('error');
    const { leases } = stubLeases();
    leases.renew.mockResolvedValue(false);
    const { service, conversionModel, userModel } = build({ leases });
    const second = { ...owedPurchase, _id: 'owed-2', conversion_id: 812 };
    conversionModel.find.mockImplementation(
      (filter: Record<string, unknown>) =>
        query(
          filter?.referral_bonus_dispatch_status ? [owedPurchase, second] : [],
        ) as never,
    );
    let resume: () => void = () => undefined;
    userModel.findById.mockReturnValueOnce({
      lean: () =>
        new Promise((done) => {
          resume = () => done(null);
        }),
    });

    const outcome = service.handleCron().catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(15_000);
    resume();

    expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
    // The first owed bonus was written; the second was never attempted.
    expect(userModel.findById).toHaveBeenCalledTimes(1);
    expect(
      conversionModel.updateOne.mock.calls.map(([filter]) => filter),
    ).toEqual([{ _id: 'owed-1' }]);
  });

  it('with the switch on, a renewal refused during the sweep stops the run before the settle step', async () => {
    process.env[SWITCH] = '1';
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    jest.useFakeTimers();
    silenceLogger('log');
    silenceLogger('warn');
    silenceLogger('error');
    const { leases } = stubLeases();
    leases.renew.mockResolvedValue(false);
    const { service, conversionModel, userModel } = build({ leases });
    conversionModel.find.mockImplementation(
      (filter: Record<string, unknown>) =>
        query(
          filter?.referral_bonus_dispatch_status ? [owedPurchase] : [],
        ) as never,
    );
    let resume: () => void = () => undefined;
    userModel.findById.mockReturnValueOnce({
      lean: () =>
        new Promise((done) => {
          resume = () => done(null);
        }),
    });

    const outcome = service.handleCron().catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(15_000);
    resume();

    expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
    // The sweep wrote its row; the settle step's first read never came.
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
    expect(
      conversionModel.find.mock.calls.filter(
        ([filter]) => 'referral_bonus_slot_freed_at' in (filter as object),
      ),
    ).toEqual([]);
  });

  it('with the switch on, a renewal refused during the settle step stops the run before the clawback', async () => {
    process.env[SWITCH] = '1';
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    jest.useFakeTimers();
    const logged = silenceLogger('log');
    silenceLogger('warn');
    silenceLogger('error');
    const { leases } = stubLeases();
    leases.renew.mockResolvedValue(false);
    const touched: string[] = [];
    const walletAdjustmentModel = new Proxy(
      {},
      {
        get: (_target, key) => {
          touched.push(String(key));
          return () => {
            throw new Error('The clawback ran.');
          };
        },
      },
    );
    const { service, conversionModel } = build({
      leases,
      walletAdjustmentModel,
    });
    let resume: () => void = () => undefined;
    conversionModel.find.mockImplementation(
      (filter: Record<string, unknown>) =>
        query(
          'referral_bonus_slot_freed_at' in filter
            ? new Promise((done) => {
                resume = () => done([]);
              })
            : [],
        ) as never,
    );

    const outcome = service.handleCron().catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(15_000);
    resume();

    expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
    // The settle step ran to its end; the clawback never started.
    expect(
      logged.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('Referral bonus')),
    ).toEqual([
      expect.stringMatching(/^Referral bonus settle \(apply\): scanned=0 /),
    ]);
    expect(touched).toEqual([]);
  });
});

/** What the settle step answers when it has nothing to do. */
const EMPTY_SETTLE_REPORT = {
  scanned: 0,
  promoted: 0,
  voided: 0,
  waiting: 0,
  unmatched: 0,
  lost: 0,
  failed: 0,
  repaired: 0,
  capped: false,
  wouldPromote: 0,
  wouldVoid: 0,
};

/** What the clawback answers when it has nothing to do. */
const EMPTY_CLAWBACK_REPORT = {
  scanned: 0,
  tookBack: 0,
  restored: 0,
  slotsFreed: 0,
  waiting: 0,
  unmatched: 0,
  skipped: 0,
  lost: 0,
  failed: 0,
  capped: false,
  wouldTakeBack: 0,
  wouldRestore: 0,
  notifyFailed: 0,
};

describe('TasksService on the daily points port (#6403 Part 2b-1)', () => {
  const originalRepair = process.env.PURCHASE_PAYOUT_REPAIR;
  const originalCron = process.env.CRON_ENABLED;
  const NOW = new Date('2026-11-15T05:00:00.000Z');
  const MEMBER = '507f1f77bcf86cd799439011';

  beforeEach(() => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    // The API's settings unless a test says otherwise: no repair, settle or
    // clawback, only the award and the sweep.
    process.env.CRON_ENABLED = 'false';
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalRepair === undefined) delete process.env.PURCHASE_PAYOUT_REPAIR;
    else process.env.PURCHASE_PAYOUT_REPAIR = originalRepair;
    if (originalCron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = originalCron;
  });

  /** A port of mocks: its reads answer nothing unless a test says so. */
  function stubPort() {
    const hook = jest.fn().mockResolvedValue({ status: 'no_referrer' });
    const rate = jest.fn().mockResolvedValue(12);
    const caps = new Map([['involve:101', { max_cap: 100 }]]);
    return {
      hook,
      rate,
      caps,
      store: {
        purchasesToMakePayable: jest.fn().mockResolvedValue([]),
        makePurchasePayable: jest.fn().mockResolvedValue(undefined),
        purchasesDueForPoints: jest.fn().mockResolvedValue([]),
        offerMaxCaps: jest.fn().mockResolvedValue(caps),
        referralBonusHook: jest.fn().mockReturnValue(hook),
        referralBonusPercent: jest.fn().mockReturnValue(rate),
        awardPurchasePoints: jest
          .fn()
          .mockResolvedValue({ payout_key: 'k', amount: 250 }),
        // #6403 Part 2b-2: the cash half.
        owedReferralBonuses: jest.fn().mockResolvedValue([]),
        recordReferralBonusAttempt: jest.fn().mockResolvedValue(undefined),
        settleReferralBonuses: jest.fn().mockResolvedValue({
          ...EMPTY_SETTLE_REPORT,
        }),
        clawbackWired: jest.fn().mockReturnValue(true),
        clawBackReferralBonuses: jest.fn().mockResolvedValue({
          ...EMPTY_CLAWBACK_REPORT,
        }),
      },
    };
  }

  /**
   * The service over the port. It holds no model (#6403 Part 2b-2): the
   * port's sweep read answers `owed`.
   */
  function onPort(
    store: ReturnType<typeof stubPort>['store'],
    options: { programme?: unknown; owed?: Record<string, unknown>[] } = {},
  ) {
    if (options.owed) store.owedReferralBonuses.mockResolvedValue(options.owed);
    const pointService = {
      addPointsToUser: jest.fn().mockResolvedValue({}),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const notifications = { dispatch: jest.fn() };
    const analytics = { capture: jest.fn() };
    const service = new TasksService(
      pointService as never,
      notifications as never,
      analytics as never,
      store as never,
      undefined,
      options.programme as never,
      undefined,
    );
    return { service, pointService, notifications, analytics };
  }

  const programmeOf = (settings: unknown) => ({
    ensureStartLine: jest.fn().mockResolvedValue(null),
    ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
    rewardSettings: jest.fn().mockResolvedValue(settings),
  });

  /** A candidate the repair may stamp: approved, unpaid, payout 1000. */
  const candidate = (id: string, conversionId: number) => ({
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    user_id: MEMBER,
    sale_amount: 250,
    payout: 1000,
  });

  it("stamps the candidates the port reads through the port's stamp, never the conversions model, and then scans by approval", async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    delete process.env.CRON_ENABLED;
    process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
    silenceLogger('log');
    silenceLogger('warn');
    const { store } = stubPort();
    store.purchasesToMakePayable.mockResolvedValue([
      candidate('c-1', 991),
      candidate('c-2', 992),
    ]);
    const { service, pointService } = onPort(store);

    await service.handleCron();

    expect(store.purchasesToMakePayable.mock.calls).toEqual([
      [{ now: NOW, windowDays: 90 }],
    ]);
    expect(pointService.hasOtherPurchaseCredit.mock.calls).toEqual([
      [MEMBER, 991, 'legacy:purchase:conversion:involve:default:991'],
      [MEMBER, 992, 'legacy:purchase:conversion:involve:default:992'],
    ]);
    const stamp = (conversionId: number) => ({
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      legacy_point_payout_key: `legacy:purchase:conversion:involve:default:${conversionId}`,
      legacy_point_reconciled_at: NOW,
      legacy_point_balance_only: true,
    });
    expect(store.makePurchasePayable.mock.calls).toEqual([
      ['c-1', stamp(991)],
      ['c-2', stamp(992)],
    ]);
    // #6403 Part 2b-2: the sweep reads through the port too, and nothing
    // else writes a conversion (nothing was owed).
    expect(store.recordReferralBonusAttempt).not.toHaveBeenCalled();
    expect(store.owedReferralBonuses).toHaveBeenCalledTimes(1);
    expect(store.purchasesDueForPoints.mock.calls).toEqual([
      [{ window: 'approval', now: NOW, windowDays: 90 }],
    ]);
  });

  it('stamps nothing in dry mode, and still scans by approval through the port', async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    delete process.env.CRON_ENABLED;
    process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
    silenceLogger('log');
    silenceLogger('warn');
    const { store } = stubPort();
    store.purchasesToMakePayable.mockResolvedValue([candidate('c-1', 991)]);
    const { service } = onPort(store);

    await service.handleCron();

    expect(store.makePurchasePayable).not.toHaveBeenCalled();
    // #6403 Part 2b-2: no conversion is written through the sweep either.
    expect(store.recordReferralBonusAttempt).not.toHaveBeenCalled();
    expect(store.purchasesDueForPoints.mock.calls).toEqual([
      [{ window: 'approval', now: NOW, windowDays: 90 }],
    ]);
  });

  it("awards each purchase the port scans through the port's award, with the port's caps, hook and rate beside the service's ledger and dollar rate", async () => {
    const logged = silenceLogger('log');
    const { store, hook, rate, caps } = stubPort();
    const purchases = [
      { _id: 'p-1', conversion_id: 801 },
      { _id: 'p-2', conversion_id: 802 },
    ];
    store.purchasesDueForPoints.mockResolvedValue(purchases);
    const { service, pointService } = onPort(store);

    await service.handleCron();

    expect(store.offerMaxCaps).toHaveBeenCalledTimes(1);
    expect(store.offerMaxCaps.mock.calls[0][0]).toBe(purchases);
    expect(store.awardPurchasePoints).toHaveBeenCalledTimes(2);
    store.awardPurchasePoints.mock.calls.forEach(
      ([conversion, collaborators], index) => {
        expect(conversion).toBe(purchases[index]);
        expect(Object.keys(collaborators)).toEqual([
          'pointService',
          'thbPerUsd',
          'referralBonus',
          'referralBonusPercent',
          'offerMaxCaps',
        ]);
        expect(collaborators.pointService).toBe(pointService);
        expect(collaborators.thbPerUsd).toBe(35);
        expect(collaborators.referralBonus).toBe(hook);
        expect(collaborators.referralBonusPercent).toBe(rate);
        expect(collaborators.offerMaxCaps).toBe(caps);
      },
    );
    // The port's answer is what the tally counts.
    expect(logged.mock.calls.map(([line]) => line)).toContain(
      'Purchase payout award: paid=2 points=500 skipped=none failed=0',
    );
    // #6403 Part 2b-2: the sweep reads through the port too.
    expect(store.owedReferralBonuses).toHaveBeenCalledTimes(1);
  });

  it("builds the inviter's bonus hook through the port with the programme's settings, the notice and the analytics, and asks the port for the rate once per purchase", async () => {
    silenceLogger('log');
    const { store } = stubPort();
    store.purchasesDueForPoints.mockResolvedValue([
      { _id: 'p-1' },
      { _id: 'p-2' },
    ]);
    const settings = {
      ...REFERRAL_REWARD_DEFAULTS,
      inviter_reward_percent: 13,
    };
    const programme = programmeOf(settings);
    const { service } = onPort(store, { programme });

    await service.handleCron();

    expect(store.referralBonusHook).toHaveBeenCalledTimes(1);
    const [callbacks] = store.referralBonusHook.mock.calls[0] as [
      Record<string, (...args: unknown[]) => Promise<unknown>>,
    ];
    expect(Object.keys(callbacks)).toEqual([
      'rewardSettings',
      'notify',
      'onAttributed',
    ]);
    await expect(callbacks.rewardSettings()).resolves.toBe(settings);
    expect(typeof callbacks.notify).toBe('function');
    expect(typeof callbacks.onAttributed).toBe('function');
    expect(store.referralBonusPercent).toHaveBeenCalledTimes(2);
    for (const [reader] of store.referralBonusPercent.mock.calls as Array<
      [() => Promise<unknown>]
    >) {
      await expect(reader()).resolves.toBe(settings);
    }
  });

  it('hands the port no settings reader when the composition has no programme', async () => {
    silenceLogger('log');
    const { store } = stubPort();
    store.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);
    const { service } = onPort(store);

    await service.handleCron();

    expect(
      (store.referralBonusHook.mock.calls[0][0] as Record<string, unknown>)
        .rewardSettings,
    ).toBeUndefined();
    expect(store.referralBonusPercent.mock.calls).toEqual([[undefined]]);
  });

  it("reads the purchase-date window's start from a fresh clock when the scan is built, ten local days back, not from the run's start", async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    silenceLogger('log');
    const { store } = stubPort();
    const later = new Date('2026-11-16T05:00:00.000Z');
    const programme = {
      ...programmeOf(REFERRAL_REWARD_DEFAULTS),
      // The clock moves a day while the run draws its start lines, after it
      // read its `now` and before it builds the scan.
      ensureStartLine: jest.fn(async () => {
        jest.setSystemTime(later);
        return null;
      }),
    };
    const { service } = onPort(store, { programme });

    await service.handleCron();

    const tenLocalDaysBefore = (at: Date) => {
      const from = new Date(at);
      from.setDate(from.getDate() - 10);
      return from;
    };
    expect(store.purchasesDueForPoints.mock.calls).toEqual([
      [
        {
          window: 'purchase_date',
          from: tenLocalDaysBefore(later),
          until: NOW,
        },
      ],
    ]);
    expect(tenLocalDaysBefore(later)).not.toEqual(tenLocalDaysBefore(NOW));
  });

  it("reads the unsettled-bonus sweep's offer caps through the port, and pays its owed bonus with the port's hook", async () => {
    silenceLogger('log');
    const { store, hook } = stubPort();
    const owed = {
      _id: 'owed-1',
      user_id: MEMBER,
      payout: 100,
      conversion_id: 812,
      legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:812',
      referral_bonus_dispatch_attempts: 0,
    };
    const { service } = onPort(store, { owed: [owed] });

    await service.handleCron();

    expect(store.offerMaxCaps.mock.calls.map(([rows]) => rows)).toEqual([
      [],
      [owed],
    ]);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook.mock.calls[0][0]).toMatchObject({
      refereeUserId: MEMBER,
      sourceConversionId: 812,
    });
  });

  it("logs the offer caps' warning through the service's own logger", async () => {
    silenceLogger('log');
    const warned = silenceLogger('warn');
    const { store } = stubPort();
    const { service } = onPort(store);

    await service.handleCron();

    const [, warn] = store.offerMaxCaps.mock.calls[0] as [
      unknown,
      (message: string) => void,
    ];
    warn(
      'Offer Max cap lookup failed; partner referral bonuses wait for the sweep: MongoServerError',
    );
    expect(warned.mock.calls).toEqual([
      [
        'Offer Max cap lookup failed; partner referral bonuses wait for the sweep: MongoServerError',
      ],
    ]);
  });

  describe("a store failure reaches the run as the store's own error", () => {
    const storeDown = Object.assign(new Error('mongo down'), { code: 6 });

    it("from the award's scan: the run rejects with it", async () => {
      silenceLogger('log');
      const { store } = stubPort();
      store.purchasesDueForPoints.mockRejectedValue(storeDown);
      const { service } = onPort(store);

      await expect(service.handleCron()).rejects.toBe(storeDown);
    });

    it("from the repair's read: logged with its stack, the award still runs, and the run fails last", async () => {
      delete process.env.CRON_ENABLED;
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      silenceLogger('log');
      silenceLogger('warn');
      const errored = silenceLogger('error');
      const { store } = stubPort();
      store.purchasesToMakePayable.mockRejectedValue(storeDown);
      store.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);
      const { service } = onPort(store);

      await expect(service.handleCron()).rejects.toThrow(
        'Purchase payout: 0 purchase(s) failed and 1 could not be planned; see the log lines above.',
      );
      expect(errored.mock.calls).toEqual([
        ['Purchase payout repair failed.', storeDown.stack],
      ]);
      expect(store.awardPurchasePoints).toHaveBeenCalledTimes(1);
    });

    it('from a stamp: logged with its stack, the next candidate is still stamped, and the run fails last', async () => {
      delete process.env.CRON_ENABLED;
      process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
      silenceLogger('log');
      silenceLogger('warn');
      const errored = silenceLogger('error');
      const { store } = stubPort();
      store.purchasesToMakePayable.mockResolvedValue([
        candidate('c-1', 991),
        candidate('c-2', 992),
      ]);
      store.makePurchasePayable.mockRejectedValueOnce(storeDown);
      const { service } = onPort(store);

      await expect(service.handleCron()).rejects.toThrow(
        'Purchase payout: 0 purchase(s) failed and 1 could not be planned; see the log lines above.',
      );
      expect(errored.mock.calls).toEqual([
        [
          'Purchase payout repair could not plan conversion c-1.',
          storeDown.stack,
        ],
      ]);
      expect(store.makePurchasePayable.mock.calls.map(([id]) => id)).toEqual([
        'c-1',
        'c-2',
      ]);
    });

    it('from an award: logged with its stack, the next purchase is still awarded, and the run fails last', async () => {
      silenceLogger('log');
      const errored = silenceLogger('error');
      const { store } = stubPort();
      store.purchasesDueForPoints.mockResolvedValue([
        { _id: 'p-1' },
        { _id: 'p-2' },
      ]);
      store.awardPurchasePoints.mockRejectedValueOnce(storeDown);
      const { service } = onPort(store);

      await expect(service.handleCron()).rejects.toThrow(
        'Purchase payout: 1 purchase(s) failed and 0 could not be planned; see the log lines above.',
      );
      expect(errored.mock.calls).toEqual([
        ['Purchase payout failed for conversion p-1.', storeDown.stack],
      ]);
      expect(store.awardPurchasePoints).toHaveBeenCalledTimes(2);
    });
  });

  describe('the cash half (#6403 Part 2b-2)', () => {
    const originalSettle = process.env.REFERRAL_BONUS_SETTLE_ENABLED;
    const originalClawback = process.env.REFERRAL_BONUS_CLAWBACK_ENABLED;
    const storeDown = Object.assign(new Error('mongo down'), { code: 6 });
    const owedRow = (id: string, attempts = 0) => ({
      _id: id,
      user_id: MEMBER,
      payout: 100,
      conversion_id: 812,
      legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:812',
      referral_bonus_dispatch_attempts: attempts,
    });
    /** The service's own logger, by its context. */
    const contextOf = (logger: unknown) =>
      (logger as { context?: unknown }).context;

    beforeEach(() => {
      delete process.env.REFERRAL_BONUS_SETTLE_ENABLED;
      delete process.env.REFERRAL_BONUS_CLAWBACK_ENABLED;
      jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    });

    afterEach(() => {
      if (originalSettle === undefined) {
        delete process.env.REFERRAL_BONUS_SETTLE_ENABLED;
      } else process.env.REFERRAL_BONUS_SETTLE_ENABLED = originalSettle;
      if (originalClawback === undefined) {
        delete process.env.REFERRAL_BONUS_CLAWBACK_ENABLED;
      } else process.env.REFERRAL_BONUS_CLAWBACK_ENABLED = originalClawback;
    });

    it("reads the bonuses still owed through the port, at the run's clock, leaving out the ids the award tried, as text", async () => {
      silenceLogger('log');
      const { store } = stubPort();
      store.purchasesDueForPoints.mockResolvedValue([
        { _id: 'p-1' },
        { _id: 'p-2' },
      ]);
      const { service } = onPort(store);

      await service.handleCron();

      expect(store.owedReferralBonuses).toHaveBeenCalledTimes(1);
      const [now, tried] = store.owedReferralBonuses.mock.calls[0];
      expect(now).toEqual(NOW);
      expect([...tried]).toEqual(['p-1', 'p-2']);
      // One clock for the run: the sweep's and the settle step's are one.
      expect(now).toBe(store.settleReferralBonuses.mock.calls[0][1].now);
    });

    it("records each owed bonus's outcome through the port, by the row's id as read, with the plan the sweep made", async () => {
      silenceLogger('log');
      const { store, hook } = stubPort();
      hook
        .mockResolvedValueOnce({ status: 'paid' })
        .mockRejectedValueOnce(
          Object.assign(new Error('slow'), { name: 'TimeoutError' }),
        );
      const { service } = onPort(store, {
        owed: [owedRow('owed-1', 2), owedRow('owed-2', 7)],
      });

      await service.handleCron();

      expect(store.recordReferralBonusAttempt.mock.calls).toEqual([
        [
          'owed-1',
          {
            $set: {
              referral_bonus_dispatch_status: 'settled',
              referral_bonus_dispatch_outcome: 'paid',
              referral_bonus_dispatch_settled_at: NOW,
            },
          },
        ],
        [
          'owed-2',
          {
            $set: {
              referral_bonus_dispatch_status: 'exhausted',
              referral_bonus_dispatch_last_error: 'TimeoutError',
            },
            $inc: { referral_bonus_dispatch_attempts: 1 },
          },
        ],
      ]);
    });

    it('skips an owed row the award tried in this pass even when the port answers it, the half of that guarantee the read does not hold', async () => {
      silenceLogger('log');
      const { store, hook } = stubPort();
      store.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);
      const { service } = onPort(store, {
        owed: [owedRow('p-1'), owedRow('owed-2')],
      });

      await service.handleCron();

      expect(hook).toHaveBeenCalledTimes(1);
      expect(
        store.recordReferralBonusAttempt.mock.calls.map(([id]) => id),
      ).toEqual(['owed-2']);
    });

    it('logs a refused record of an attempt by its kind, and still records the next owed bonus', async () => {
      silenceLogger('log');
      const errored = silenceLogger('error');
      const { store } = stubPort();
      store.recordReferralBonusAttempt.mockRejectedValueOnce(
        Object.assign(new Error('refused'), { name: 'MongoServerError' }),
      );
      const { service } = onPort(store, {
        owed: [owedRow('owed-1'), owedRow('owed-2')],
      });

      await service.handleCron();

      expect(
        store.recordReferralBonusAttempt.mock.calls.map(([id]) => id),
      ).toEqual(['owed-1', 'owed-2']);
      expect(errored.mock.calls).toEqual([
        ['referral bonus sweep could not record an outcome: MongoServerError'],
      ]);
    });

    it("lets a failed read of the bonuses owed reach the run as the store's own error, after the award and before the settle step and the clawback", async () => {
      delete process.env.CRON_ENABLED;
      process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
      silenceLogger('log');
      const { store } = stubPort();
      store.purchasesDueForPoints.mockResolvedValue([{ _id: 'p-1' }]);
      store.owedReferralBonuses.mockRejectedValueOnce(storeDown);
      const { service } = onPort(store, {
        programme: programmeOf(REFERRAL_REWARD_DEFAULTS),
      });

      await expect(service.handleCron()).rejects.toBe(storeDown);

      expect(store.awardPurchasePoints).toHaveBeenCalledTimes(1);
      expect(store.settleReferralBonuses).not.toHaveBeenCalled();
      expect(store.clawBackReferralBonuses).not.toHaveBeenCalled();
    });

    it('asks the port for the settle step even when it is off, in mode off, as main asked the helper', async () => {
      silenceLogger('log');
      const { store } = stubPort();
      const { service } = onPort(store);

      await service.handleCron();

      expect(
        store.settleReferralBonuses.mock.calls.map(([, run]) => run),
      ).toEqual([{ mode: 'off', now: NOW }]);
      expect(store.clawBackReferralBonuses).not.toHaveBeenCalled();
    });

    it("settles through the port in the step's mode, with the notice, the analytics and the service's own logger", async () => {
      delete process.env.CRON_ENABLED;
      process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
      const logged = silenceLogger('log');
      const { store } = stubPort();
      store.settleReferralBonuses.mockResolvedValue({
        ...EMPTY_SETTLE_REPORT,
        scanned: 3,
        promoted: 1,
        voided: 1,
        waiting: 1,
      });
      const { service, notifications, analytics } = onPort(store, {
        programme: programmeOf(REFERRAL_REWARD_DEFAULTS),
      });

      await service.handleCron();

      expect(store.settleReferralBonuses).toHaveBeenCalledTimes(1);
      const [callbacks, run] = store.settleReferralBonuses.mock.calls[0];
      expect(Object.keys(callbacks)).toEqual(['notify', 'analytics', 'logger']);
      expect(run).toEqual({ mode: 'apply', now: NOW });
      expect(callbacks.logger).toBeInstanceOf(Logger);
      expect(contextOf(callbacks.logger)).toBe('TasksService');
      await callbacks.notify({
        userId: MEMBER,
        amount: 1,
        currency: 'THB',
        idempotencyKey: 'k',
      });
      await callbacks.analytics({
        referrerId: MEMBER,
        bonus: 1,
        currency: 'THB',
        idempotencyKey: 'k',
      });
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(analytics.capture).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls.map(([line]) => line)).toContain(
        'Referral bonus settle (apply): scanned=3 promoted=1 voided=1 waiting=1 unmatched=0 lost=0 repaired=0 failed=0 capped=false would_promote=0 would_void=0',
      );
    });

    it('fails the run last when the settle step counts a failure, after the clawback ran', async () => {
      delete process.env.CRON_ENABLED;
      process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
      silenceLogger('log');
      const { store } = stubPort();
      store.settleReferralBonuses.mockResolvedValue({
        ...EMPTY_SETTLE_REPORT,
        failed: 1,
      });
      const { service } = onPort(store, {
        programme: programmeOf(REFERRAL_REWARD_DEFAULTS),
      });

      await expect(service.handleCron()).rejects.toThrow(
        'Referral bonus settle: 1 bonus(es) could not be settled; see the log lines above.',
      );
      expect(store.clawBackReferralBonuses).toHaveBeenCalledTimes(1);
    });

    it("runs the clawback through the port in the step's mode, with the service's own logger and the notice, once the port says it is wired and the hold reads clear", async () => {
      delete process.env.CRON_ENABLED;
      process.env.REFERRAL_BONUS_CLAWBACK_ENABLED = '1';
      const logged = silenceLogger('log');
      const { store } = stubPort();
      store.clawBackReferralBonuses.mockResolvedValue({
        ...EMPTY_CLAWBACK_REPORT,
        scanned: 2,
        tookBack: 1,
        slotsFreed: 1,
      });
      const programme = programmeOf(REFERRAL_REWARD_DEFAULTS);
      const { service, notifications } = onPort(store, { programme });

      await service.handleCron();

      expect(store.clawBackReferralBonuses).toHaveBeenCalledTimes(1);
      const [callbacks, run] = store.clawBackReferralBonuses.mock.calls[0];
      expect(Object.keys(callbacks)).toEqual(['logger', 'notify']);
      expect(run).toEqual({ mode: 'apply', now: NOW });
      expect(contextOf(callbacks.logger)).toBe('TasksService');
      await callbacks.notify({
        kind: 'take_back',
        userId: MEMBER,
        amount: 1,
        currency: 'THB',
        reference: '812',
        idempotencyKey: 'k',
      });
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      // The wiring is asked before the hold is read, and the hold before the run.
      const [firstWired] = store.clawbackWired.mock.invocationCallOrder;
      const [holdRead] = programme.rewardSettings.mock.invocationCallOrder;
      const [clawedBack] =
        store.clawBackReferralBonuses.mock.invocationCallOrder;
      expect(firstWired).toBeLessThan(holdRead);
      expect(holdRead).toBeLessThan(clawedBack);
      expect(logged.mock.calls.map(([line]) => line)).toContain(
        'Referral bonus clawback (apply): scanned=2 took_back=1 restored=0 slots_freed=1 waiting=0 unmatched=0 skipped=0 lost=0 failed=0 capped=false would_take_back=0 would_restore=0 notify_failed=0',
      );
    });

    it('warns that the clawback is not wired when the port says so, and then reads no hold for it and runs nothing', async () => {
      delete process.env.CRON_ENABLED;
      process.env.REFERRAL_BONUS_CLAWBACK_ENABLED = '1';
      silenceLogger('log');
      const warned = silenceLogger('warn');
      const { store } = stubPort();
      store.clawbackWired.mockReturnValue(false);
      const programme = programmeOf(REFERRAL_REWARD_DEFAULTS);
      const { service } = onPort(store, { programme });

      await service.handleCron();

      expect(warned.mock.calls).toEqual([
        [
          'Referral bonus clawback (apply) skipped: the wallet adjustment store is not wired.',
        ],
      ]);
      expect(store.clawBackReferralBonuses).not.toHaveBeenCalled();
      expect(programme.rewardSettings).not.toHaveBeenCalled();
    });

    it('fails the run last when the clawback counts a failure', async () => {
      delete process.env.CRON_ENABLED;
      process.env.REFERRAL_BONUS_CLAWBACK_ENABLED = '1';
      silenceLogger('log');
      const { store } = stubPort();
      store.clawBackReferralBonuses.mockResolvedValue({
        ...EMPTY_CLAWBACK_REPORT,
        failed: 2,
      });
      const { service } = onPort(store, {
        programme: programmeOf(REFERRAL_REWARD_DEFAULTS),
      });

      await expect(service.handleCron()).rejects.toThrow(
        'Referral bonus clawback: 2 bonus(es) or page(s) could not be handled; see the log lines above.',
      );
    });
  });
});
