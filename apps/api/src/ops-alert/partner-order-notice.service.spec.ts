import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV } from './partner-order-notice';

describe('PartnerOrderNoticeService (#3133 C1)', () => {
  const prior = process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];

  afterEach(() => {
    if (prior === undefined) {
      delete process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];
    } else {
      process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = prior;
    }
  });

  function harness() {
    const create = jest.fn().mockResolvedValue({});
    const findOne = jest.fn();
    const aggregate = jest.fn();
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new PartnerOrderNoticeService(
      { create, findOne, aggregate } as never,
      { dispatch } as never,
    );
    return { service, create, findOne, aggregate, dispatch };
  }

  it('records a saved notice without alerting', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = 'true';
    const { service, create, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'saved',
      reason: 'pending',
      conversion_id: '9001',
      offer_id: 10,
      conversion_status: 'pending',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        partner: 'involve',
        outcome: 'saved',
        reason: 'pending',
        conversion_id: '9001',
        offer_id: 10,
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('alerts on save_failed when the opt-in flag is on', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = 'true';
    const { service, dispatch } = harness();
    const receivedAt = new Date('2026-10-07T05:00:00.000Z');

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'pricing_refused',
      conversion_id: '9002',
      offer_id: 20,
      received_at: receivedAt,
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.save_failed',
        occurrenceId: expect.stringContaining(
          'save-failed:involve:9002:pricing_refused:',
        ),
        vars: expect.objectContaining({
          reason: 'pricing_refused',
          reference: '9002',
          machine: 'involve',
          brands: '20',
        }),
      }),
    );
  });

  it('does not alert on save_failed while the flag is dark', async () => {
    delete process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];
    const { service, create, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'pricing_refused',
      conversion_id: '9003',
    });

    expect(create).toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('never throws when the notice write fails', async () => {
    const { service, create, dispatch } = harness();
    create.mockRejectedValue(new Error('mongo down'));

    await expect(
      service.record({
        partner: 'involve',
        outcome: 'saved',
        reason: 'pending',
      }),
    ).resolves.toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('reads the latest Involve notice time for the silence check', async () => {
    const { service, findOne } = harness();
    const receivedAt = new Date('2026-10-06T12:00:00.000Z');
    findOne.mockReturnValue({
      sort: () => ({
        select: () => ({
          lean: async () => ({ received_at: receivedAt }),
        }),
      }),
    });

    await expect(service.latestInvolveReceivedAt()).resolves.toEqual(
      receivedAt,
    );
  });

  it('aggregates daily totals by outcome', async () => {
    const { service, aggregate } = harness();
    aggregate.mockResolvedValue([
      { _id: 'saved', count: 8 },
      { _id: 'held', count: 2 },
      { _id: 'save_failed', count: 1 },
    ]);

    await expect(
      service.dailyTotals(
        'involve',
        '2026-10-06',
        new Date('2026-10-07T00:00:00Z'),
      ),
    ).resolves.toEqual({
      day: '2026-10-06',
      partner: 'involve',
      total: 11,
      saved: 8,
      held: 2,
      dropped: 0,
      save_failed: 1,
    });
  });

  it('never puts a member identifier into a save-failure alert', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = 'true';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'pricing_refused',
      conversion_id: '9004',
      received_at: new Date('2026-10-07T05:00:00.000Z'),
    });

    const payload = JSON.stringify(dispatch.mock.calls[0][0]);
    expect(payload).not.toMatch(/user_id|aff_sub|@|phone/i);
  });
});
