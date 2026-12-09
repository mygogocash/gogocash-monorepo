import { PartnerRereadHealthService } from './partner-reread-health.service';
import { MongoPartnerRereadHealthAdapter } from './partner-reread-health.mongo.adapter';

describe('PartnerRereadHealthService (#3110)', () => {
  // 03:30 Bangkok on 21 Oct 2026.
  const t0 = new Date('2026-10-20T20:30:00.000Z');

  function build(existing?: Record<string, unknown>) {
    const healthModel = {
      findById: jest.fn().mockReturnValue({
        lean: () => ({
          exec: jest
            .fn()
            .mockResolvedValue(
              existing ? { _id: 'involve', ...existing } : null,
            ),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const opsAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const service = new PartnerRereadHealthService(
      new MongoPartnerRereadHealthAdapter(healthModel as never),
      opsAlerts as never,
    );
    return { service, healthModel, opsAlerts };
  }

  it('emails ops on the second failed run in a row, once per partner per Bangkok day', async () => {
    const { service, opsAlerts, healthModel } = build({
      consecutive_failures: 1,
      consecutive_zero_row_runs: 0,
      first_zero_row_at: null,
      last_outcome: 'failed',
    });

    const { alert } = await service.recordRun(
      'involve',
      { kind: 'failed', failedMonths: ['2026-01', '2026-08'] },
      t0,
    );

    expect(alert?.type).toBe('consecutive_failures');
    expect(opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.partner_reread_unhealthy',
      occurrenceId: 'partner-reread-failing:involve:2026-10-21',
      vars: {
        partner: 'Involve Asia',
        count: '2',
        failedMonths: '2026-01, 2026-08',
        occurredAt: t0.toISOString(),
      },
    });
    expect(healthModel.updateOne).toHaveBeenCalledWith(
      { _id: 'involve' },
      {
        $set: {
          consecutive_failures: 2,
          consecutive_zero_row_runs: 0,
          first_zero_row_at: null,
          last_outcome: 'failed',
          last_reason: null,
          dropped_no_currency: 0,
        },
      },
      { upsert: true },
    );
  });

  it('names at most six failed months and counts the rest', async () => {
    const { service, opsAlerts } = build({ consecutive_failures: 1 });
    const months = [
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
    ];

    await service.recordRun(
      'optimise',
      { kind: 'failed', failedMonths: months },
      t0,
    );

    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrenceId: 'partner-reread-failing:optimise:2026-10-21',
        vars: expect.objectContaining({
          partner: 'Optimise',
          failedMonths:
            '2026-01, 2026-02, 2026-03, 2026-04, 2026-05, 2026-06 and 2 more',
        }),
      }),
    );
  });

  it('emails ops after 24 hours of 0 orders', async () => {
    const { service, opsAlerts } = build({
      consecutive_failures: 0,
      consecutive_zero_row_runs: 2,
      first_zero_row_at: new Date(t0.getTime() - 25 * 60 * 60 * 1000),
      last_outcome: 'ok',
    });

    await service.recordRun('accesstrade', { kind: 'ok', ingested: 0 }, t0);

    expect(opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.partner_reread_unhealthy',
      occurrenceId: 'partner-reread-quiet:accesstrade:2026-10-21',
      vars: {
        partner: 'AccessTrade',
        quietHours: '25',
        occurredAt: t0.toISOString(),
      },
    });
  });

  it('does not email on a single 0-order run', async () => {
    const { service, opsAlerts } = build();
    const { alert } = await service.recordRun(
      'involve',
      { kind: 'ok', ingested: 0 },
      t0,
    );
    expect(alert).toBeNull();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('never throws when Mongo or mail is down', async () => {
    const service = new PartnerRereadHealthService(
      new MongoPartnerRereadHealthAdapter({
        findById: () => ({
          lean: () => ({
            exec: () => Promise.reject(new Error('mongo down')),
          }),
        }),
      } as never),
      { dispatch: jest.fn() } as never,
    );
    await expect(
      service.recordRun('involve', { kind: 'ok', ingested: 1 }),
    ).resolves.toEqual({ alert: null });

    const mailDown = build({ consecutive_failures: 1 });
    mailDown.opsAlerts.dispatch.mockRejectedValue(new Error('smtp down'));
    await expect(
      mailDown.service.recordRun(
        'involve',
        { kind: 'failed', failedMonths: [] },
        t0,
      ),
    ).resolves.toMatchObject({ alert: { type: 'consecutive_failures' } });
  });

  it('names the closed failure reason in the email and stores it on the health record', async () => {
    const { service, opsAlerts, healthModel } = build({
      consecutive_failures: 1,
    });

    await service.recordRun(
      'impact',
      {
        kind: 'failed',
        failedMonths: ['2026-07'],
        reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
      },
      t0,
    );

    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrenceId: 'partner-reread-failing:impact:2026-10-21',
        vars: expect.objectContaining({
          partner: 'Impact',
          reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
        }),
      }),
    );
    expect(healthModel.updateOne).toHaveBeenCalledWith(
      { _id: 'impact' },
      {
        $set: expect.objectContaining({
          last_outcome: 'failed',
          last_reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
        }),
      },
      { upsert: true },
    );
  });

  it('stores a skipped run with its reason and emails nobody', async () => {
    const { service, opsAlerts, healthModel } = build({
      consecutive_failures: 0,
    });

    const { alert } = await service.recordRun(
      'impact',
      { kind: 'skipped', reason: 'switch_on_gate_or_credentials_missing' },
      t0,
    );

    expect(alert).toBeNull();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(healthModel.updateOne).toHaveBeenCalledWith(
      { _id: 'impact' },
      {
        $set: expect.objectContaining({
          last_outcome: 'skipped',
          last_reason: 'switch_on_gate_or_credentials_missing',
        }),
      },
      { upsert: true },
    );
  });

  it('stores how many Actions the run dropped for a missing currency on the health record', async () => {
    const { service, healthModel } = build({ consecutive_failures: 0 });

    await service.recordRun(
      'impact',
      { kind: 'ok', ingested: 2, droppedNoCurrency: 2 },
      t0,
    );

    expect(healthModel.updateOne).toHaveBeenCalledWith(
      { _id: 'impact' },
      { $set: expect.objectContaining({ dropped_no_currency: 2 }) },
      { upsert: true },
    );
  });
});
