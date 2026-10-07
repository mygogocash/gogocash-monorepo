import { REFERRAL_REWARD_DEFAULTS } from './referral-reward-settings';
import { TasksService } from './tasksService';

jest.mock('src/utils/helper', () => ({
  rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
}));

/**
 * The Offer model the nightly pass reads partner shops' live Max cap from
 * (#2847). No shop here has a cap of its own, so the global limit applies.
 */
const noCappedShops = () => ({
  find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
});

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
    // #3101 ↔ #3107 — bonus waits for Confirmed; fixture uses settled spelling.
    conversion_status: 'approved',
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
    // Bare stubs: most cases here never reach the bonus hook. Tests that do
    // arm the hook rebuild TasksService with real user / programme fixtures.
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
      undefined,
      undefined,
      noCappedShops() as never,
    );
  });

  it('given a purchase still owes its inviter and payouts are paused > then the nightly pass waits without spending an attempt', async () => {
    /*
     * End to end through the real cron entry point, because the risk here is
     * wiring rather than arithmetic: a sweep composed into a module the worker
     * never boots would pass every unit test and retry nothing forever.
     *
     * Emergency pause (#3101) is the "pay later" brake — not the admin enable
     * switch, which only stamps new sign-ups. An operator who pauses for a
     * week must not come back to find a week of real money marked permanently
     * unpayable, so a pause costs time and never one of the eight tries.
     */
    const referrerId = '507f1f77bcf86cd7994390ff';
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
    const pausedProgramme = {
      ensureStartLine: jest.fn().mockResolvedValue(null),
      ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
      rewardSettings: jest.fn().mockResolvedValue({
        ...REFERRAL_REWARD_DEFAULTS,
        referral_bonus_paused: true,
      }),
    };
    const pausedService = new TasksService(
      pointService as never,
      conversionModel as never,
      { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
      {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            referred_by: referrerId,
            referral_bonus_eligible: true,
          }),
        }),
      } as never,
      {
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ referral_bonus_percent: 15 }),
        }),
      } as never,
      { updateOne: jest.fn() } as never,
      notifications as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      pausedProgramme as never,
      noCappedShops() as never,
    );

    await pausedService.handleCron();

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
      const svc = new TasksService(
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
      process.env.REFERRAL_BONUS_ENABLED = 'true';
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
      const svc = new TasksService(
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
      friend: {
        referred_by: string;
        referral_bonus_eligible: boolean;
      } = { referred_by: inviterId, referral_bonus_eligible: true },
    ) {
      process.env.REFERRAL_BONUS_ENABLED = 'true';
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
      const svc = new TasksService(
        pointService as never,
        conversionModel as never,
        { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) } as never,
        {
          findById: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(friend),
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

    it('given the shop has its Max cap switched Off (0) > then the global safety limit applies, as in the wallet', async () => {
      const { svc, referralPayoutModel } = harness(
        [{ offer_id: PARTNER_OFFER_ID, source: 'involve', max_cap: 0 }],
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

      it('given the friend is stamped ineligible > then partner awards settle without paying and spend no retry attempt', async () => {
        /*
         * #3100 + #3101 — points and referral stay separate. The admin enable
         * switch no longer gates live payouts; the signup stamp does. An
         * ineligible friend settles on award/sweep (no pending backlog), so a
         * later admin On never invents case-2 money.
         */
        const { svc, offerModel, referralPayoutModel } = harness(
          [],
          rows(),
          undefined,
          { referred_by: inviterId, referral_bonus_eligible: false },
        );
        offersReadFails(offerModel);

        await svc.handleCron();

        const writes = outcomeWrites();
        expect(writes.map(({ id }) => id).sort()).toEqual([
          'fresh-partner',
          'owed-partner',
        ]);
        for (const { update } of writes) {
          expect(update.$set).toMatchObject({
            referral_bonus_dispatch_status: 'settled',
            referral_bonus_dispatch_outcome: 'ineligible',
          });
          expect(update.$inc).toBeUndefined();
        }
        expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
      });

      it('given payouts are paused by an operator > then every partner purchase answers disabled and spends no retry attempt', async () => {
        /*
         * #3101 — emergency pause is the only live payout brake that defers
         * without settling. The admin enable switch stamps new sign-ups only;
         * turning it off must not park already-owed bonuses as "disabled".
         */
        const referralProgramme = {
          ensureStartLine: jest.fn().mockResolvedValue(null),
          ensureReferralV2StartLine: jest.fn().mockResolvedValue(null),
          rewardSettings: jest.fn().mockResolvedValue({
            ...REFERRAL_REWARD_DEFAULTS,
            referral_bonus_paused: true,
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
      });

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

describe('Point TasksService GGQ catch-up (#3100)', () => {
  let service: TasksService;
  let conversionModel: {
    find: jest.Mock;
    updateOne: jest.Mock;
  };
  let pointService: { addPointsToUser: jest.Mock };
  let userModel: { findById: jest.Mock };

  beforeEach(() => {
    pointService = { addPointsToUser: jest.fn().mockResolvedValue({}) };
    conversionModel = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([]),
          }),
        }),
        lean: jest.fn().mockResolvedValue([]),
      }),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    const bare = { findOne: jest.fn().mockReturnValue({ lean: jest.fn() }) };
    // Default: no inviter. Award still wires the referral hook (#3101); the
    // stamp settles ineligible / no_referrer instead of env-gating the wire.
    userModel = {
      findById: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ referral_bonus_eligible: false }),
      }),
    };
    service = new TasksService(
      pointService as never,
      conversionModel as never,
      bare as never,
      userModel as never,
      bare as never,
      { updateOne: jest.fn() } as never,
      { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      undefined,
      noCappedShops() as never,
    );
  });

  it('given dry-run catch-up > then it lists owed rows older than 90 days and writes nothing', async () => {
    conversionModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            {
              _id: 'old1',
              conversion_id: 42,
              source: 'involve',
              provider_account: 'default',
              user_id: '507f1f77bcf86cd799439011',
              offer_name: 'Shopee TH',
              payout: 1000,
              sale_amount: 250,
              currency: 'THB',
              conversion_status: 'approved',
              lifecycle_occurred_at: new Date('2026-05-01T00:00:00.000Z'),
            },
          ]),
        }),
      }),
    });

    const report = await service.catchupPurchaseGgqPoints({
      apply: false,
      now: new Date('2026-10-07T00:00:00.000Z'),
    });

    expect(report.mode).toBe('dry-run');
    expect(report.owed).toBe(1);
    expect(report.olderThanRepairWindow).toBe(1);
    expect(report.rows[0]).toMatchObject({
      conversionId: 42,
      shop: 'Shopee TH',
      pointsDue: 250,
      needsStamp: true,
      olderThanRepairWindow: true,
    });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(pointService.addPointsToUser).not.toHaveBeenCalled();
  });

  it('given an ineligible friend and a points award > then GGQ completes and referral settles without owed backlog (#3101)', async () => {
    /*
     * #3339 separated points from referral; #3101 always wires the referral
     * hook. An ineligible / unreferred friend must not leave a pending owed
     * row that a later admin On would invent money for — settle instead.
     */
    const ready = {
      _id: 'ready1',
      conversion_id: 701,
      source: 'involve',
      provider_account: 'default',
      user_id: '507f1f77bcf86cd799439011',
      currency: 'THB',
      sale_amount: 250,
      payout: 100,
      conversion_status: 'approved',
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:701',
      legacy_point_amount: 250,
    };
    conversionModel.find.mockImplementation((filter: any) => ({
      lean: jest
        .fn()
        .mockResolvedValue(
          filter?.referral_bonus_dispatch_status ? [] : [ready],
        ),
    }));

    await service.handleCron();

    expect(pointService.addPointsToUser).toHaveBeenCalled();
    const completion = conversionModel.updateOne.mock.calls.find(
      ([filter]: any[]) =>
        filter?._id === 'ready1' &&
        (filter as { legacy_point_reconciliation_status?: string })
          .legacy_point_reconciliation_status === 'ready',
    );
    expect(completion).toBeDefined();
    const completionSet = (
      completion as [unknown, { $set: Record<string, unknown> }]
    )[1].$set;
    expect(completionSet.add_point).toBe(true);
    // Hook is always wired — completion stamps pending, then the hook settles.
    expect(completionSet.referral_bonus_dispatch_status).toBe('pending');

    const settle = conversionModel.updateOne.mock.calls.find(
      ([filter, update]: any[]) =>
        filter?._id === 'ready1' &&
        update?.$set?.referral_bonus_dispatch_status === 'settled',
    );
    expect(settle).toBeDefined();
    const settleSet = (
      settle as [unknown, { $set: Record<string, unknown> }]
    )[1].$set;
    // No inviter on the friend fixture → no_referrer (same final: not owed).
    expect(settleSet.referral_bonus_dispatch_outcome).toBe('no_referrer');
  });
});
