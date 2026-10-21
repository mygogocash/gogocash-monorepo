import { MissingOrderPartnerRecordCron } from './missing-order-partner-record.cron';

describe('MissingOrderPartnerRecordCron (#3115)', () => {
  const env = { ...process.env };

  afterEach(() => {
    process.env = { ...env };
  });

  function makeCron(run = jest.fn().mockResolvedValue({ checked: 0 })) {
    return { cron: new MissingOrderPartnerRecordCron({ run } as never), run };
  }

  it('given the switch unset > then it does nothing (default off)', async () => {
    delete process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED;
    const { cron, run } = makeCron();

    await cron.run();

    expect(run).not.toHaveBeenCalled();
  });

  it('given this stack does not own crons > then it does nothing', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED = '1';
    const { cron, run } = makeCron();

    await cron.run();

    expect(run).not.toHaveBeenCalled();
  });

  it('given 1 > then it writes', async () => {
    delete process.env.CRON_ENABLED;
    process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED = '1';
    const { cron, run } = makeCron();

    await cron.run();

    expect(run).toHaveBeenCalledWith({ apply: true });
  });

  it('given dry-run > then it only counts', async () => {
    delete process.env.CRON_ENABLED;
    process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED = 'dry-run';
    const { cron, run } = makeCron();

    await cron.run();

    expect(run).toHaveBeenCalledWith({ apply: false });
  });

  it('given the run fails > then the tick does not throw', async () => {
    delete process.env.CRON_ENABLED;
    process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED = '1';
    const { cron } = makeCron(jest.fn().mockRejectedValue(new Error('down')));

    await expect(cron.run()).resolves.toBeUndefined();
  });
});
