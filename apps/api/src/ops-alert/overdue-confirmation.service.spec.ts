import {
  OverdueConfirmationService,
  promisedConfirmDays,
} from './overdue-confirmation.service';
import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import { OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV } from './partner-order-notice';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { partnerPaymentOverdueMongoMatch } from 'src/withdraw/cronjob/involve-reconciliation-cohorts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-07T00:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

describe('promisedConfirmDays (#3133 F3)', () => {
  it('is Tracking plus Confirm for a three-step shop', () => {
    expect(
      promisedConfirmDays({
        tracking_mode: 'manual',
        tracking_days: 10,
        confirm_mode: 'manual',
        confirm_days: 30,
      }),
    ).toBe(40);
  });

  it('is the combined window for a two-step shop', () => {
    expect(
      promisedConfirmDays({
        flow_type: 'two_step',
        tracking_mode: 'manual',
        tracking_days: 10,
        confirm_mode: 'manual',
        confirm_days: 30,
      }),
    ).toBe(30);
  });

  it('uses the platform defaults for a shop with no windows', () => {
    expect(promisedConfirmDays({})).toBe(60);
  });
});

describe('OverdueConfirmationService (#3133 F3)', () => {
  const prior = process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];

  afterEach(() => {
    if (prior === undefined) {
      delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    } else {
      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = prior;
    }
  });

  function harness(pending: unknown[], offers: unknown[] = []) {
    const select = jest.fn(() => ({
      // A sort or a cap here is the bug: the database would sort the whole
      // pending set in memory, and a cap would hide a newer overdue order
      // behind older in-window ones.
      sort: () => {
        throw new Error('do not sort pending rows in the database');
      },
      limit: () => {
        throw new Error('do not cap pending rows before the shop window');
      },
      lean: async () => pending,
    }));
    const conversionFind = jest.fn().mockReturnValue({ select });
    const offerFind = jest.fn().mockReturnValue({
      select: () => ({ lean: async () => offers }),
    });
    const conversionWrites = {
      updateOne: jest.fn(),
      updateMany: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new OverdueConfirmationService(
      new MongoAlertDigestsAdapter(
        { find: conversionFind, ...conversionWrites } as never,
        { find: offerFind } as never,
        {} as never,
        {} as never,
      ),
      { dispatch } as never,
    );
    return {
      service,
      dispatch,
      conversionFind,
      select,
      offerFind,
      conversionWrites,
    };
  }

  // Shopee: Tracking 30 + Confirm 30 = 60 days.
  const SHOPEE = {
    offer_id: 10,
    offer_name: 'Shopee TH - CPS',
    tracking_mode: 'manual',
    tracking_days: 30,
    confirm_mode: 'manual',
    confirm_days: 30,
  };
  // A short two-step shop: 7 days in all.
  const QUICK = {
    offer_id: 20,
    offer_name_display: 'Quick Shop',
    flow_type: 'two_step',
    confirm_mode: 'manual',
    confirm_days: 7,
  };

  it('stays off and reads nothing while the switch is unset', async () => {
    delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    const { service, dispatch, conversionFind } = harness([
      { conversion_id: 1, offer_id: 10, datetime_conversion: daysAgo(400) },
    ]);

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'disabled',
    });
    expect(conversionFind).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('lists Pending orders past their shop confirmation time, oldest first, and never writes', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch, conversionFind, conversionWrites } = harness(
      [
        // 10 days old in a 7-day shop: overdue.
        {
          conversion_id: 'quick-1',
          offer_id: 20,
          source: 'involve',
          datetime_conversion: daysAgo(10),
        },
        // 61 days old in a 60-day shop: overdue, and older.
        {
          conversion_id: 'shopee-1',
          offer_id: 10,
          source: 'involve',
          datetime_conversion: daysAgo(61),
        },
        // 45 days old in a 60-day shop: still inside the window.
        {
          conversion_id: 'shopee-2',
          offer_id: 10,
          source: 'involve',
          datetime_conversion: daysAgo(45),
        },
      ],
      [SHOPEE, QUICK],
    );

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 2,
      status: 'sent',
    });
    expect(conversionFind).toHaveBeenCalledWith({
      conversion_status: 'pending',
      offer_name: { $ne: REFERRAL_BONUS_OFFER_NAME },
      datetime_conversion: { $type: 'date', $lte: daysAgo(1) },
    });
    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.overdue_confirmation',
      occurrenceId: 'overdue-confirmation:2026-10-07',
      batchSize: 2,
      vars: { count: '2', occurredAt: NOW.toISOString() },
      table: [
        [
          'Involve Asia',
          'Shopee TH - CPS',
          'shopee-1',
          '2026-08-07',
          '60 days',
        ],
        ['Involve Asia', 'Quick Shop', 'quick-1', '2026-09-27', '7 days'],
      ],
    });
    expect(conversionWrites.updateOne).not.toHaveBeenCalled();
    expect(conversionWrites.updateMany).not.toHaveBeenCalled();
    expect(conversionWrites.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('asks the database to leave minted referral bonus rows out of the pending list (#3484 S2a)', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const { service, conversionFind } = harness([]);

    await service.sweepAndAlert(NOW);

    // A bonus is minted pending and has no shop, so it would read as an
    // overdue partner order. The query is what keeps it out.
    expect(conversionFind).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_status: 'pending',
        offer_name: { $ne: REFERRAL_BONUS_OFFER_NAME },
      }),
    );
  });

  it('uses the longest window when one partner offer id has several catalogue rows', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness(
      [
        {
          conversion_id: 'c1',
          offer_id: 20,
          source: 'involve',
          datetime_conversion: daysAgo(10),
        },
      ],
      [QUICK, { ...SHOPEE, offer_id: 20 }],
    );

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'noop',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('falls back to the default window and the stored shop name for an unknown offer', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness([
      {
        conversion_id: 'c9',
        offer_id: 99,
        offer_name: 'Old Shop',
        source: 'optimise',
        datetime_conversion: daysAgo(61),
      },
    ]);

    await service.sweepAndAlert(NOW);
    expect(dispatch.mock.calls[0][0].table).toEqual([
      ['Optimise', 'Old Shop', 'c9', '2026-08-07', '60 days'],
    ]);
  });

  it('lists the oldest 50 and says how many more there are', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const pending = Array.from({ length: 55 }, (_, i) => ({
      conversion_id: `c${i}`,
      offer_id: 10,
      source: 'involve',
      datetime_conversion: daysAgo(100 + i),
    }));
    const { service, dispatch } = harness(pending, [SHOPEE]);

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 55,
      status: 'sent',
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.table).toHaveLength(50);
    expect(input.table[0][2]).toBe('c54');
    expect(input.vars).toEqual({
      count: '55',
      occurredAt: NOW.toISOString(),
      overflowCount: '5',
    });
  });

  it('never puts a member into the list', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch, select } = harness(
      [
        {
          conversion_id: 'c1',
          offer_id: 10,
          source: 'involve',
          datetime_conversion: daysAgo(61),
          user_id: '68bf99fed9667685c1637607',
          aff_sub1: 'user_id:68bf99fed9667685c1637607',
        },
      ],
      [SHOPEE],
    );

    await service.sweepAndAlert(NOW);
    expect(JSON.stringify(dispatch.mock.calls[0][0])).not.toContain(
      '68bf99fed9667685c1637607',
    );
    // The read itself never asks for the member.
    expect(select).toHaveBeenCalledWith({
      conversion_id: 1,
      offer_id: 1,
      offer_name: 1,
      source: 1,
      datetime_conversion: 1,
    });
  });

  it('answers noop when nothing is overdue, and failed instead of throwing', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    await expect(harness([]).service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'noop',
    });

    const broken = new OverdueConfirmationService(
      new MongoAlertDigestsAdapter(
        {
          find: () => ({
            select: () => ({
              lean: async () => {
                throw new Error('mongo down');
              },
            }),
          }),
        } as never,
        { find: jest.fn() } as never,
        {} as never,
        {} as never,
      ),
      { dispatch: jest.fn() } as never,
    );
    await expect(broken.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'failed',
    });
  });

  it('reports a duplicate as skipped', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness(
      [
        {
          conversion_id: 'c1',
          offer_id: 10,
          datetime_conversion: daysAgo(61),
        },
      ],
      [SHOPEE],
    );
    dispatch.mockResolvedValue({ status: 'skipped_duplicate' });

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 1,
      status: 'skipped',
    });
  });

  describe('what it logs (#6401 Part 9)', () => {
    const MEMBER = '68bf99fed9667685c1637607';

    it('logs nothing on any channel when it sends, and never the member', async () => {
      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
      const { service } = harness(
        [
          {
            conversion_id: 'c1',
            offer_id: 10,
            datetime_conversion: daysAgo(61),
            user_id: MEMBER,
            aff_sub1: `user_id:${MEMBER}`,
          },
        ],
        [SHOPEE],
      );
      const capture = captureEveryLog();
      try {
        await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
          listed: 1,
          status: 'sent',
        });

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER);
      } finally {
        capture.restore();
      }
    });

    it.each<[string, boolean]>([
      ['the pending read fails', false],
      ['the offer read fails after the pending read', true],
    ])(
      'logs one error line with the stack when %s, and nothing else on any channel',
      async (_label, pendingReads) => {
        process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
        const down = async () => {
          throw new Error('mongo down');
        };
        const conversionModel = {
          find: () => ({
            select: () => ({
              lean: pendingReads
                ? async () => [
                    {
                      conversion_id: 'c1',
                      offer_id: 10,
                      datetime_conversion: daysAgo(61),
                    },
                  ]
                : down,
            }),
          }),
        };
        const offerModel = { find: () => ({ select: () => ({ lean: down }) }) };
        const service = new OverdueConfirmationService(
          new MongoAlertDigestsAdapter(
            conversionModel as never,
            offerModel as never,
            {} as never,
            {} as never,
          ),
          { dispatch: jest.fn() } as never,
        );
        const capture = captureEveryLog();
        try {
          await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
            listed: 0,
            status: 'failed',
          });

          expect(capture.calls).toEqual([
            {
              via: 'Logger.prototype.error',
              args: [
                'Overdue confirmation digest failed.',
                expect.stringContaining('mongo down'),
              ],
            },
          ]);
          expect(capture.writes).toEqual([]);
        } finally {
          capture.restore();
        }
      },
    );
  });
});

describe('OverdueConfirmationService payment overdue (#3107)', () => {
  const prior = process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];

  beforeEach(() => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
  });

  afterEach(() => {
    if (prior === undefined) {
      delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    } else {
      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = prior;
    }
  });

  function paymentHarness(rows: unknown[], count: number = rows.length) {
    const chain: Record<string, jest.Mock> = {};
    chain.select = jest.fn(() => chain);
    chain.sort = jest.fn(() => chain);
    chain.limit = jest.fn(() => chain);
    chain.lean = jest.fn(async () => rows);
    const conversionModel = {
      countDocuments: jest.fn().mockResolvedValue(count),
      find: jest.fn().mockReturnValue(chain),
    };
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new OverdueConfirmationService(
      new MongoAlertDigestsAdapter(
        conversionModel as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      { dispatch } as never,
    );
    return { service, conversionModel, chain, dispatch };
  }

  const PAYMENT_ROWS = [
    {
      conversion_id: 9001,
      offer_id: 77,
      offer_name: 'Shopee TH - CPS',
      partner_approved_at: daysAgo(98),
    },
    {
      conversion_id: 9002,
      offer_id: 78,
      offer_name: '',
      partner_approved_at: daysAgo(80),
    },
  ];

  it('P1 sends nothing unless OVERDUE_CONFIRMATION_ALERT_ENABLED=1', async () => {
    delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    const { service, conversionModel } = paymentHarness([]);
    await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
      listed: 0,
      status: 'disabled',
    });
    expect(conversionModel.countDocuments).not.toHaveBeenCalled();
  });

  it('P2 sends nothing when no order is overdue', async () => {
    const { service, conversionModel, dispatch } = paymentHarness([], 0);
    await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
      listed: 0,
      status: 'noop',
    });
    expect(conversionModel.find).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('P3 lists approved Involve orders unpaid 75 days after approval, one email a Bangkok day', async () => {
    const { service, dispatch } = paymentHarness(PAYMENT_ROWS);
    await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
      listed: 2,
      status: 'sent',
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.payment_overdue',
      occurrenceId: 'payment-overdue:2026-10-07',
      batchSize: 2,
      vars: {
        count: '2',
        days: '75',
        occurredAt: NOW.toISOString(),
      },
      table: [
        ['Shopee TH - CPS', '9001', '2026-07-01', '98 days'],
        ['Offer #78', '9002', '2026-07-19', '80 days'],
      ],
    });
  });

  it('P4 judges the stamped approval time 75 days back, oldest first, at most 50 rows', async () => {
    const { service, conversionModel, chain } = paymentHarness(PAYMENT_ROWS);
    await service.sweepPaymentOverdue(NOW);
    const approvedBy = daysAgo(75);
    expect(conversionModel.countDocuments).toHaveBeenCalledWith(
      partnerPaymentOverdueMongoMatch(approvedBy),
    );
    expect(conversionModel.find).toHaveBeenCalledWith(
      partnerPaymentOverdueMongoMatch(approvedBy),
    );
    expect(chain.sort).toHaveBeenCalledWith({ partner_approved_at: 1 });
    expect(chain.limit).toHaveBeenCalledWith(50);
  });

  it('P5 says how many are not listed', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      conversion_id: 1000 + i,
      offer_name: 'Shop',
      partner_approved_at: daysAgo(90),
    }));
    const { service, dispatch } = paymentHarness(rows, 57);
    await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
      listed: 57,
      status: 'sent',
    });
    const sent = dispatch.mock.calls[0][0];
    expect(sent.vars.overflowCount).toBe('7');
    expect(sent.batchSize).toBe(57);
  });

  it('P6 a database error is a failed run and never throws', async () => {
    const { service, conversionModel } = paymentHarness([]);
    conversionModel.countDocuments.mockRejectedValue(new Error('down'));
    await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
      listed: 0,
      status: 'failed',
    });
  });

  it('P7 an email already sent today counts as skipped', async () => {
    const { service, dispatch } = paymentHarness(PAYMENT_ROWS);
    dispatch.mockResolvedValue({ status: 'skipped_duplicate' });
    await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
      listed: 2,
      status: 'skipped',
    });
  });

  describe('what it logs (#6401 Part 9)', () => {
    it('logs nothing on any channel when it sends', async () => {
      const { service } = paymentHarness(PAYMENT_ROWS);
      const capture = captureEveryLog();
      try {
        await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
          listed: 2,
          status: 'sent',
        });

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });

    it.each<[string, boolean]>([
      ['the count fails', true],
      ['the list read fails after the count', false],
    ])(
      'logs one error line with the stack when %s, and nothing else on any channel',
      async (_label, countFails) => {
        const { service, conversionModel, chain } =
          paymentHarness(PAYMENT_ROWS);
        if (countFails) {
          conversionModel.countDocuments.mockRejectedValue(
            new Error('mongo down'),
          );
        } else {
          chain.lean.mockRejectedValue(new Error('mongo down'));
        }
        const capture = captureEveryLog();
        try {
          await expect(service.sweepPaymentOverdue(NOW)).resolves.toEqual({
            listed: 0,
            status: 'failed',
          });

          expect(capture.calls).toEqual([
            {
              via: 'Logger.prototype.error',
              args: [
                'Payment overdue digest failed.',
                expect.stringContaining('mongo down'),
              ],
            },
          ]);
          expect(capture.writes).toEqual([]);
        } finally {
          capture.restore();
        }
      },
    );
  });
});
