import { REFERRAL_REWARD_DEFAULTS } from './referral-reward-settings';
import { TasksService } from './tasksService';

jest.mock('src/utils/helper', () => ({
  rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
}));

describe('Point TasksService legacy purchase writer', () => {
  let service: TasksService;
  let pointService: { addPointsToUser: jest.Mock };
  let notifications: { dispatch: jest.Mock };
  let conversionModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
    updateMany: jest.Mock;
  };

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
    pointService = { addPointsToUser: jest.fn().mockResolvedValue({}) };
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
    // Referral bonus is OFF by default (REFERRAL_BONUS_ENABLED unset), so the
    // hook short-circuits before touching these models — bare stubs suffice.
    const pointModel = {
      findOne: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    const feeRateModel = {
      findOne: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    const userModel = {
      findById: jest.fn().mockReturnValue({ lean: jest.fn() }),
    };
    const referralPayoutModel = { updateOne: jest.fn() };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const analytics = {
      capture: jest.fn().mockResolvedValue(undefined),
    };
    service = new TasksService(
      pointService as never,
      conversionModel as never,
      pointModel as never,
      userModel as never,
      feeRateModel as never,
      referralPayoutModel as never,
      notifications as never,
      analytics as never,
    );
  });

  it('given a purchase still owes its inviter and payouts are off > then the nightly pass waits without spending an attempt', async () => {
    /*
     * End to end through the real cron entry point, because the risk here is
     * wiring rather than arithmetic: a sweep composed into a module the worker
     * never boots would pass every unit test and retry nothing forever.
     *
     * Payouts are off in this harness (REFERRAL_BONUS_ENABLED unset), which is
     * the case that matters most. An operator who switches payouts off for a
     * week must not come back to find a week of real money marked permanently
     * unpayable, so a pause has to cost time and never one of the eight tries.
     */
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

  // Wiring proof for the cashback.confirmed notification: the cron composes the
  // notify hook and passes it into the purchase writer.
  it('given a reconciled conversion > then dispatches cashback.confirmed keyed on the payout key', async () => {
    conversionModel.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([conversion]),
    });

    await service.handleCron();

    expect(notifications.dispatch).toHaveBeenCalledWith({
      userId: '507f1f77bcf86cd799439011',
      event: 'cashback.confirmed',
      occurrenceId: conversion.legacy_point_payout_key,
      vars: { amount: '250', currency: 'points', reference: '701' },
    });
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

    await expect(service.handleCron()).rejects.toThrow('crash after point');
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

  describe('referral bonus wiring (REFERRAL_BONUS_ENABLED)', () => {
    const original = process.env.REFERRAL_BONUS_ENABLED;
    afterEach(() => {
      if (original === undefined) delete process.env.REFERRAL_BONUS_ENABLED;
      else process.env.REFERRAL_BONUS_ENABLED = original;
    });

    it('pays the inviter cash — 10% of the brand raw cashback — after the friend is credited', async () => {
      process.env.REFERRAL_BONUS_ENABLED = 'true';
      const referrerId = '507f1f77bcf86cd7994390ff';
      const pointModel = { findOne: jest.fn() };
      // referrerLookup: the friend's User record carries referred_by.
      const userModel = {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ referred_by: referrerId }),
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
      const svc = new TasksService(
        pointService as never,
        conversionModel as never,
        pointModel as never,
        userModel as never,
        feeRateModel as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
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
      process.env.REFERRAL_BONUS_ENABLED = 'true';
      const referrerId = '507f1f77bcf86cd7994390ff';
      const pointModel = { findOne: jest.fn() };
      const userModel = {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ referred_by: referrerId }),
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
      const svc = new TasksService(
        pointService as never,
        conversionModel as never,
        pointModel as never,
        userModel as never,
        feeRateModel as never,
        referralPayoutModel as never,
        notifications as never,
        { capture: jest.fn().mockResolvedValue(undefined) } as never,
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
      process.env.REFERRAL_BONUS_ENABLED = 'true';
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
          lean: jest.fn().mockResolvedValue({ referred_by: inviterId }),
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
      const svc = new TasksService(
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
  let conversionModel: { find: jest.Mock; updateOne: jest.Mock };

  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    conversionModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    const bare = { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) };
    service = new TasksService(
      { addPointsToUser: jest.fn() } as never,
      conversionModel as never,
      bare as never,
      { findById: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      bare as never,
      { updateOne: jest.fn() } as never,
      { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });

  afterEach(() => {
    if (originalRepair === undefined) delete process.env.PURCHASE_PAYOUT_REPAIR;
    else process.env.PURCHASE_PAYOUT_REPAIR = originalRepair;
    if (originalCron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = originalCron;
  });

  it('given the repair is unset > then the scan is the one it always was', async () => {
    delete process.env.PURCHASE_PAYOUT_REPAIR;
    await service.handleCron();

    // The award scan plus the unsettled-bonus sweep. No repair pass ran.
    expect(conversionModel.find).toHaveBeenCalledTimes(2);
    const filter = conversionModel.find.mock.calls[0][0] as Record<string, any>;
    // The original shape, not merely the original results.
    expect(Array.isArray(filter.$or)).toBe(true);
    expect(filter.datetime_conversion.$gte).toBeInstanceOf(Date);
    expect(filter.$and).toBeUndefined();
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
    });
  });
});
