import {
  INVOLVE_NOTICE_SILENCE_MS,
  InvolveNoticeSilenceService,
} from './involve-notice-silence.service';

describe('InvolveNoticeSilenceService', () => {
  const notices = {
    latestInvolveReceivedAt: jest.fn(),
  };
  const opsAlerts = {
    dispatch: jest.fn(),
  };

  beforeEach(() => {
    jest.resetAllMocks();
    delete process.env.INVOLVE_NOTICE_SILENCE_ALERT_ENABLED;
  });

  function service() {
    return new InvolveNoticeSilenceService(
      notices as never,
      opsAlerts as never,
    );
  }

  it('pins the 24h silence window', () => {
    expect(INVOLVE_NOTICE_SILENCE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('stays disabled unless the env flag is literal true', async () => {
    const result = await service().sweepAndAlert();
    expect(result.status).toBe('disabled');
    expect(notices.latestInvolveReceivedAt).not.toHaveBeenCalled();
  });

  it('noops when a notice arrived inside 24h', async () => {
    process.env.INVOLVE_NOTICE_SILENCE_ALERT_ENABLED = 'true';
    const now = new Date('2026-10-07T12:00:00.000Z');
    notices.latestInvolveReceivedAt.mockResolvedValue(
      new Date(now.getTime() - 6 * 60 * 60 * 1000),
    );
    const result = await service().sweepAndAlert(now);
    expect(result.status).toBe('noop');
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('dispatches when silence exceeds 24h', async () => {
    process.env.INVOLVE_NOTICE_SILENCE_ALERT_ENABLED = 'true';
    const now = new Date('2026-10-07T12:00:00.000Z');
    const last = new Date(now.getTime() - 30 * 60 * 60 * 1000);
    notices.latestInvolveReceivedAt.mockResolvedValue(last);
    opsAlerts.dispatch.mockResolvedValue({ status: 'sent' });
    const result = await service().sweepAndAlert(now);
    expect(result.status).toBe('sent');
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.involve_notice_silence',
        vars: expect.objectContaining({ count: '30', machine: 'involve' }),
      }),
    );
  });
});
