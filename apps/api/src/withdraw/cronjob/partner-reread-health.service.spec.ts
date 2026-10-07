import { PartnerRereadHealthService } from './partner-reread-health.service';

describe('PartnerRereadHealthService (#3110)', () => {
  const t0 = new Date('2026-10-07T03:30:00.000Z');

  function build(opts?: {
    existing?: {
      consecutive_failures?: number;
      consecutive_zero_row_runs?: number;
      first_zero_row_at?: Date | null;
      last_outcome?: 'ok' | 'failed' | 'skipped';
    };
  }) {
    const healthModel = {
      findById: jest.fn().mockReturnValue({
        lean: () => ({
          exec: jest
            .fn()
            .mockResolvedValue(
              opts?.existing ? { _id: 'involve', ...opts.existing } : null,
            ),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const opsAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const service = new PartnerRereadHealthService(
      healthModel as never,
      opsAlerts as never,
    );
    return { service, healthModel, opsAlerts };
  }

  it('alerts and emails after the second consecutive failure', async () => {
    const { service, opsAlerts, healthModel } = build({
      existing: {
        consecutive_failures: 1,
        consecutive_zero_row_runs: 0,
        first_zero_row_at: null,
        last_outcome: 'failed',
      },
    });

    const { alert } = await service.recordRun(
      { kind: 'failed', reason: 'Involve timeout' },
      'involve',
      t0,
    );

    expect(alert?.type).toBe('consecutive_failures');
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.partner_reread_unhealthy',
        vars: expect.objectContaining({
          machine: 'involve',
          count: '2',
        }),
      }),
    );
    expect(healthModel.updateOne).toHaveBeenCalledWith(
      { _id: 'involve' },
      expect.objectContaining({
        $set: expect.objectContaining({ consecutive_failures: 2 }),
      }),
      { upsert: true },
    );
  });

  it('does not email on a single 0-row run', async () => {
    const { service, opsAlerts } = build();
    const { alert } = await service.recordRun(
      { kind: 'ok', ingested: 0 },
      'involve',
      t0,
    );
    expect(alert).toBeNull();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('never throws when Mongo or mail is down', async () => {
    const service = new PartnerRereadHealthService(
      {
        findById: () => ({
          lean: () => ({
            exec: () => Promise.reject(new Error('mongo down')),
          }),
        }),
      } as never,
      { dispatch: jest.fn() } as never,
    );
    await expect(
      service.recordRun({ kind: 'ok', ingested: 1 }),
    ).resolves.toEqual({ alert: null });
  });
});
