import { MintLedgerRetentionCron } from './mint-ledger-retention.cron';

const NOTHING_DONE = {
  due: 0,
  extended: 0,
  unchanged: 0,
  skipped_member: 0,
  truncated: false,
};

describe('MintLedgerRetentionCron (#3109)', () => {
  const env = { ...process.env };

  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.MINT_LEDGER_RETENTION_ENABLED;
  });

  afterEach(() => {
    process.env = { ...env };
  });

  function makeCron(sweep = jest.fn().mockResolvedValue(NOTHING_DONE)) {
    return { cron: new MintLedgerRetentionCron({ sweep } as never), sweep };
  }

  it('passes on the stub: given the switch unset > then it does nothing (default off)', async () => {
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).not.toHaveBeenCalled();
  });

  it.each(['true', '0', ' 1', 'yes', ''])(
    'passes on the stub: given the switch %p > then it does nothing, so a typo cannot write',
    async (raw) => {
      process.env.MINT_LEDGER_RETENTION_ENABLED = raw;
      const { cron, sweep } = makeCron();

      await cron.run();

      expect(sweep).not.toHaveBeenCalled();
    },
  );

  it('given the literal 1 > then it applies', async () => {
    process.env.MINT_LEDGER_RETENTION_ENABLED = '1';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).toHaveBeenCalledWith({ apply: true });
  });

  it('given dry-run > then it only counts', async () => {
    process.env.MINT_LEDGER_RETENTION_ENABLED = 'dry-run';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).toHaveBeenCalledWith({ apply: false });
  });

  it('passes on the stub: given this stack does not own crons > then it does nothing, even with the switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.MINT_LEDGER_RETENTION_ENABLED = '1';
    const { cron, sweep } = makeCron();

    await cron.run();

    expect(sweep).not.toHaveBeenCalled();
  });

  it('given the sweep fails > then the tick does not throw, and the next tick retries', async () => {
    process.env.MINT_LEDGER_RETENTION_ENABLED = '1';
    const { cron, sweep } = makeCron(
      jest.fn().mockRejectedValue(new Error('database down')),
    );

    await expect(cron.run()).resolves.toBeUndefined();
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});
