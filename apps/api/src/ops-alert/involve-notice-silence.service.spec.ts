import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import {
  INVOLVE_NOTICE_SILENCE_AFTER_MS,
  INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV,
} from './partner-order-notice';

describe('InvolveNoticeSilenceService (#3133 C1)', () => {
  const prior = process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];

  afterEach(() => {
    if (prior === undefined) {
      delete process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];
    } else {
      process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = prior;
    }
  });

  function harness(latest: Date | null) {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new InvolveNoticeSilenceService(
      { latestInvolveReceivedAt: jest.fn().mockResolvedValue(latest) } as never,
      { dispatch } as never,
    );
    return { service, dispatch };
  }

  it('stays dark when the opt-in flag is unset', async () => {
    delete process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];
    const { service, dispatch } = harness(new Date(0));
    await expect(service.checkAndAlert()).resolves.toEqual({
      status: 'disabled',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not page an environment that has never received a notice', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = 'true';
    const { service, dispatch } = harness(null);
    await expect(service.checkAndAlert()).resolves.toEqual({
      status: 'no_notices_yet',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('reports healthy when the newest notice is under 24 hours old', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = 'true';
    const now = new Date('2026-10-07T12:00:00.000Z');
    const latest = new Date(now.getTime() - 6 * 60 * 60 * 1000);
    const { service, dispatch } = harness(latest);
    await expect(service.checkAndAlert(now)).resolves.toEqual({
      status: 'healthy',
      hoursSilent: 6,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('alerts once the silence crosses 24 hours', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = 'true';
    const now = new Date('2026-10-07T12:00:00.000Z');
    const latest = new Date(
      now.getTime() - INVOLVE_NOTICE_SILENCE_AFTER_MS - 60_000,
    );
    const { service, dispatch } = harness(latest);

    await expect(service.checkAndAlert(now)).resolves.toEqual({
      status: 'alerted',
      hoursSilent: 24,
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.involve_notice_silence',
        occurrenceId: expect.stringMatching(
          /^involve-notice-silence:\d{4}-\d{2}-\d{2}$/,
        ),
        vars: expect.objectContaining({
          machine: 'involve',
          threshold: '24',
          occurredAt: latest.toISOString(),
        }),
      }),
    );
  });
});
