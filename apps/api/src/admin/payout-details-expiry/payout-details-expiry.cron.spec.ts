import { PayoutDetailsExpiryCron } from './payout-details-expiry.cron';

const NOTHING_DONE = {
  stamped: 0,
  noticed: 0,
  expired: 0,
  refused: 0,
  blocked: 0,
  skipped: 0,
};

describe('PayoutDetailsExpiryCron (#3473)', () => {
  const env = { ...process.env };

  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.WITHDRAWALS_ENABLED;
    delete process.env.PAYOUT_DETAILS_EXPIRY_ENABLED;
  });

  afterEach(() => {
    process.env = { ...env };
  });

  function makeCron(sweep = jest.fn().mockResolvedValue(NOTHING_DONE)) {
    return { cron: new PayoutDetailsExpiryCron({ sweep } as never), sweep };
  }

  it('given the switch unset > then it does nothing (default off)', async () => {
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).not.toHaveBeenCalled();
  });

  it.each(['true', '0', ' 1', 'yes', ''])(
    'given the switch %p > then it does nothing, so a typo cannot write',
    async (raw) => {
      process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = raw;
      const { cron, sweep } = makeCron();

      await cron.run();

      expect(sweep).not.toHaveBeenCalled();
    },
  );

  it('given the literal 1 > then it applies', async () => {
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).toHaveBeenCalledWith({ apply: true });
  });

  it('given dry-run > then it only counts', async () => {
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = 'dry-run';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).toHaveBeenCalledWith({ apply: false });
  });

  it('given this stack does not own crons > then it does nothing, even with the switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).not.toHaveBeenCalled();
  });

  it('given withdrawals are switched off > then it does nothing, so no request ends under the master brake', async () => {
    process.env.WITHDRAWALS_ENABLED = 'false';
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).not.toHaveBeenCalled();
  });

  it('given the switch is changed between ticks > then the next tick follows it', async () => {
    const { cron, sweep } = makeCron();

    await cron.run();
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    await cron.run();

    expect(sweep).toHaveBeenCalledTimes(1);
    expect(sweep).toHaveBeenCalledWith({ apply: true });
  });

  it('given the sweep fails > then the tick does not throw, and the next tick retries', async () => {
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    const { cron, sweep } = makeCron(
      jest.fn().mockRejectedValue(new Error('database down')),
    );

    await expect(cron.run()).resolves.toBeUndefined();
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});
