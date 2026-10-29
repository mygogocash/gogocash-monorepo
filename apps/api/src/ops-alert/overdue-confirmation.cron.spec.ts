import { OverdueConfirmationCron } from './overdue-confirmation.cron';
import { OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV } from './partner-order-notice';

describe('OverdueConfirmationCron (#3133 F3, #3107)', () => {
  const priorAlert = process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
  const priorCron = process.env.CRON_ENABLED;

  afterEach(() => {
    if (priorAlert === undefined)
      delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    else process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = priorAlert;
    if (priorCron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = priorCron;
  });

  function harness() {
    const overdue = {
      sweepAndAlert: jest.fn().mockResolvedValue({ listed: 0, status: 'noop' }),
      sweepPaymentOverdue: jest
        .fn()
        .mockResolvedValue({ listed: 0, status: 'noop' }),
    };
    return { overdue, cron: new OverdueConfirmationCron(overdue as never) };
  }

  it('sends the Pending list, then the payment-overdue list, when both gates are open', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    delete process.env.CRON_ENABLED;
    const { overdue, cron } = harness();
    await cron.run();
    expect(overdue.sweepAndAlert).toHaveBeenCalledTimes(1);
    expect(overdue.sweepPaymentOverdue).toHaveBeenCalledTimes(1);
    expect(overdue.sweepAndAlert.mock.invocationCallOrder[0]).toBeLessThan(
      overdue.sweepPaymentOverdue.mock.invocationCallOrder[0],
    );
  });

  it('sends neither while OVERDUE_CONFIRMATION_ALERT_ENABLED is not 1', async () => {
    delete process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
    delete process.env.CRON_ENABLED;
    const { overdue, cron } = harness();
    await cron.run();
    expect(overdue.sweepAndAlert).not.toHaveBeenCalled();
    expect(overdue.sweepPaymentOverdue).not.toHaveBeenCalled();
  });

  it('sends neither on a stack that does not own crons (CRON_ENABLED=false)', async () => {
    process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
    process.env.CRON_ENABLED = 'false';
    const { overdue, cron } = harness();
    await cron.run();
    expect(overdue.sweepAndAlert).not.toHaveBeenCalled();
    expect(overdue.sweepPaymentOverdue).not.toHaveBeenCalled();
  });
});
