import {
  OverdueConfirmationService,
  resolveConfirmDays,
} from './overdue-confirmation.service';

describe('resolveConfirmDays', () => {
  it('accepts 1..365 integers and otherwise defaults to 30', () => {
    expect(resolveConfirmDays(45)).toBe(45);
    expect(resolveConfirmDays(0)).toBe(30);
    expect(resolveConfirmDays(null)).toBe(30);
    expect(resolveConfirmDays('14')).toBe(30);
  });
});

describe('OverdueConfirmationService', () => {
  const conversionModel = {
    find: jest.fn(),
  };
  const offerModel = {
    find: jest.fn(),
  };
  const opsAlerts = {
    dispatch: jest.fn(),
  };

  beforeEach(() => {
    jest.resetAllMocks();
    delete process.env.OVERDUE_CONFIRMATION_ALERT_ENABLED;
  });

  function service() {
    return new OverdueConfirmationService(
      conversionModel as never,
      offerModel as never,
      opsAlerts as never,
    );
  }

  it('stays disabled unless the env flag is literal true', async () => {
    const result = await service().sweepAndAlert();
    expect(result.status).toBe('disabled');
    expect(conversionModel.find).not.toHaveBeenCalled();
  });

  it('findOverdue keeps only pending rows past confirm_days', async () => {
    const now = new Date('2026-10-07T00:00:00.000Z');
    const leanPending = jest.fn().mockResolvedValue([
      {
        conversion_id: 1,
        offer_id: 10,
        offer_name: 'Shopee',
        source: 'involve',
        datetime_conversion: new Date('2026-08-01T00:00:00.000Z'),
      },
      {
        conversion_id: 2,
        offer_id: 10,
        offer_name: 'Shopee',
        source: 'involve',
        datetime_conversion: new Date('2026-10-06T00:00:00.000Z'),
      },
    ]);
    conversionModel.find.mockReturnValue({
      select: () => ({
        sort: () => ({ lean: leanPending }),
      }),
    });
    offerModel.find.mockReturnValue({
      select: () => ({
        lean: jest.fn().mockResolvedValue([{ offer_id: 10, confirm_days: 14 }]),
      }),
    });

    const rows = await service().findOverdue(now);
    expect(rows.map((r) => r.conversion_id)).toEqual([1]);
    expect(rows[0].confirm_days).toBe(14);
  });
});
