import { OverdueConfirmationService } from './overdue-confirmation.service';
import { OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV } from './partner-order-notice';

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
    const conversionFind = jest.fn().mockReturnValue({
      select: () => ({
        sort: () => ({
          // A cap here is the bug: the oldest pending rows are not the
          // overdue ones when a short window sits behind longer ones.
          limit: () => {
            throw new Error(
              'do not limit pending rows before the per-shop confirm window',
            );
          },
          lean: async () => pending,
        }),
      }),
    });
    const offerFind = jest.fn().mockReturnValue({
      select: () => ({
        lean: async () => offers,
      }),
    });
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new OverdueConfirmationService(
      { find: conversionFind } as never,
      { find: offerFind } as never,
      { dispatch } as never,
    );
    return { service, dispatch, conversionFind, offerFind };
  }

  it('stays dark when the opt-in flag is unset', async () => {
    delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    const { service, dispatch } = harness([
      {
        conversion_id: '1',
        offer_id: 10,
        datetime_conversion: new Date('2020-01-01T00:00:00Z'),
      },
    ]);
    await expect(service.sweepAndAlert()).resolves.toEqual({
      listed: 0,
      status: 'disabled',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('lists pending orders past the shop confirm window', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = 'true';
    const now = new Date('2026-10-07T00:00:00.000Z');
    const { service, dispatch } = harness(
      [
        {
          conversion_id: 'c1',
          offer_id: 10,
          offer_name: 'Shopee',
          source: 'involve',
          // 45 days before now → past a 30-day confirm window.
          datetime_conversion: new Date('2026-08-20T00:00:00.000Z'),
        },
        {
          conversion_id: 'c2',
          offer_id: 10,
          offer_name: 'Shopee',
          source: 'involve',
          // Yesterday → still inside the window.
          datetime_conversion: new Date('2026-10-06T00:00:00.000Z'),
        },
      ],
      [
        {
          offer_id: 10,
          offer_name: 'Shopee TH',
          confirm_mode: 'manual',
          confirm_days: 30,
        },
      ],
    );

    await expect(service.sweepAndAlert(now)).resolves.toEqual({
      listed: 1,
      status: 'sent',
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.overdue_confirmation',
        vars: expect.objectContaining({ count: '1' }),
        table: [['involve', 'Shopee TH', 'c1', '2026-08-20', '30d']],
      }),
    );
  });

  it('lists a newer short-window order that an oldest-first cap would hide', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = 'true';
    const now = new Date('2026-10-07T00:00:00.000Z');
    const { service, dispatch, conversionFind } = harness(
      [
        {
          conversion_id: 'old-long-window',
          offer_id: 10,
          source: 'involve',
          // 20 days old, 60-day window: still inside.
          datetime_conversion: new Date('2026-09-17T00:00:00.000Z'),
        },
        {
          conversion_id: 'newer-short-window',
          offer_id: 20,
          source: 'involve',
          // 10 days old, 7-day window: overdue, and newer than the row above.
          datetime_conversion: new Date('2026-09-27T00:00:00.000Z'),
        },
      ],
      [
        { offer_id: 10, confirm_mode: 'manual', confirm_days: 60 },
        { offer_id: 20, confirm_mode: 'manual', confirm_days: 7 },
      ],
    );

    await expect(service.sweepAndAlert(now)).resolves.toEqual({
      listed: 1,
      status: 'sent',
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        vars: expect.objectContaining({ count: '1' }),
        table: [
          ['involve', 'Offer #20', 'newer-short-window', '2026-09-27', '7d'],
        ],
      }),
    );
    const filter = conversionFind.mock.calls[0]?.[0] as {
      datetime_conversion: { $lte: Date };
    };
    expect(filter.datetime_conversion.$lte.toISOString()).toBe(
      '2026-10-06T00:00:00.000Z',
    );
  });

  it('returns noop when nothing is overdue', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = 'true';
    const now = new Date('2026-10-07T00:00:00.000Z');
    const { service, dispatch } = harness(
      [
        {
          conversion_id: 'fresh',
          offer_id: 10,
          datetime_conversion: new Date('2026-10-06T00:00:00.000Z'),
        },
      ],
      [{ offer_id: 10, confirm_mode: 'manual', confirm_days: 30 }],
    );
    await expect(service.sweepAndAlert(now)).resolves.toEqual({
      listed: 0,
      status: 'noop',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
