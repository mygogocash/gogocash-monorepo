import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { OpsAlertService } from './ops-alert.service';
import {
  INVOLVE_NOTICE_SILENCE_AFTER_MS,
  INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV,
} from './partner-order-notice';

const HOUR_MS = 60 * 60 * 1000;

describe('InvolveNoticeSilenceService (#3133 C1)', () => {
  const prior = process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];

  afterEach(() => {
    if (prior === undefined) {
      delete process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];
    } else {
      process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = prior;
    }
  });

  function harness(latest: Date | null | Error, opsAlerts?: OpsAlertService) {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const latestReceivedAt = jest.fn(() =>
      latest instanceof Error
        ? Promise.reject(latest)
        : Promise.resolve(latest),
    );
    const service = new InvolveNoticeSilenceService(
      { latestReceivedAt } as never,
      opsAlerts ?? ({ dispatch } as never),
    );
    return { service, dispatch, latestReceivedAt };
  }

  const NOW = new Date('2026-10-07T12:00:00.000Z');

  it('stays off and reads nothing while the switch is unset', async () => {
    delete process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV];
    const { service, dispatch, latestReceivedAt } = harness(new Date(0));

    await expect(service.checkAndAlert(NOW)).resolves.toEqual({
      status: 'disabled',
    });
    expect(latestReceivedAt).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not alert an environment that has never logged a notice', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness(null);

    await expect(service.checkAndAlert(NOW)).resolves.toEqual({
      status: 'no_notices_yet',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('stays quiet through a normal 17-hour gap', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch, latestReceivedAt } = harness(
      new Date(NOW.getTime() - 17 * HOUR_MS),
    );

    await expect(service.checkAndAlert(NOW)).resolves.toEqual({
      status: 'healthy',
      hoursSilent: 17,
    });
    expect(latestReceivedAt).toHaveBeenCalledWith('involve');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('alerts the admins once the silence reaches 24 hours', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = '1';
    const latest = new Date(NOW.getTime() - INVOLVE_NOTICE_SILENCE_AFTER_MS);
    const { service, dispatch } = harness(latest);

    await expect(service.checkAndAlert(NOW)).resolves.toEqual({
      status: 'alerted',
      hoursSilent: 24,
    });
    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.involve_notice_silence',
      occurrenceId: `involve-notice-silence:${latest.toISOString()}:2026-10-07`,
      vars: {
        count: '24',
        machine: 'Involve Asia',
        occurredAt: latest.toISOString(),
        occurredAtFailure: NOW.toISOString(),
      },
    });
  });

  it('reports a failed read instead of throwing', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness(new Error('mongo down'));

    await expect(service.checkAndAlert(NOW)).resolves.toEqual({
      status: 'failed',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  /**
   * Idempotent per window, through the REAL dispatcher: the hourly check
   * finds the same stall again all day, and the delivery ledger turns every
   * repeat into a duplicate instead of a second email.
   */
  it('sends one email per stall per Bangkok day, however often it checks', async () => {
    process.env[INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV] = '1';
    const claimed = new Set<string>();
    const deliveryModel = {
      create: jest.fn(async (row: { idempotency_key: string }) => {
        if (claimed.has(row.idempotency_key)) {
          throw Object.assign(new Error('E11000 duplicate key'), {
            code: 11000,
          });
        }
        claimed.add(row.idempotency_key);
        return row;
      }),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const sendEmail = jest.fn().mockResolvedValue({ providerMessageId: 'm1' });
    const opsAlerts = new OpsAlertService(
      new MongoAlertLedgerAdapter(deliveryModel as never),
      { sendEmail } as never,
      { renderOpsAlert: jest.fn().mockResolvedValue('<html></html>') } as never,
      {
        recipientsFor: jest.fn().mockResolvedValue(['ops@example.com']),
      } as never,
      { get: () => 'ops@example.com' } as never,
    );
    const latest = new Date('2026-10-06T05:00:00.000Z');
    const { service } = harness(latest, opsAlerts);

    // 12:00, 13:00 and 14:00 Bangkok on 7 Oct, then 06:00 Bangkok on 8 Oct.
    await service.checkAndAlert(new Date('2026-10-07T05:00:00.000Z'));
    await service.checkAndAlert(new Date('2026-10-07T06:00:00.000Z'));
    await service.checkAndAlert(new Date('2026-10-07T07:00:00.000Z'));
    expect(sendEmail).toHaveBeenCalledTimes(1);

    await service.checkAndAlert(new Date('2026-10-07T23:00:00.000Z'));
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });
});
