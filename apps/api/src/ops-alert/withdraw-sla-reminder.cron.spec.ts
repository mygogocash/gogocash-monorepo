import { WithdrawSlaReminderCron } from './withdraw-sla-reminder.cron';

describe('WithdrawSlaReminderCron', () => {
  it('delegates to the sweep', async () => {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ alerted: 1, status: 'sent' });
    await new WithdrawSlaReminderCron({ sweepAndAlert } as never).run();
    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
  });

  it('logs a noop tick so operators can see the sweep is alive', async () => {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ alerted: 0, status: 'noop' });
    const cron = new WithdrawSlaReminderCron({ sweepAndAlert } as never);
    const log = jest
      .spyOn((cron as unknown as { logger: { log: jest.Mock } }).logger, 'log')
      .mockImplementation(() => undefined);
    await cron.run();
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/Withdraw SLA reminder:.*status=noop/),
    );
  });

  it('never throws when the sweep rejects', async () => {
    const sweepAndAlert = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new WithdrawSlaReminderCron({ sweepAndAlert } as never).run(),
    ).resolves.toBeUndefined();
  });
});
