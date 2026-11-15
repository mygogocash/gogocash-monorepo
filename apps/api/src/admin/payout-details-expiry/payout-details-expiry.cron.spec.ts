import { Logger } from '@nestjs/common';

import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  WriteFenceLostError,
  currentWriteFence,
  registerSchedulerFenceSource,
} from 'src/common/scheduler-lock/scheduler-fence';

import { PayoutDetailsExpiryCron } from './payout-details-expiry.cron';
import { PayoutDetailsExpiryFenceRefusedError } from './payout-details-expiry.service';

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

  describe('the scheduler write fence (#6358 Part 2 B)', () => {
    const fence: WriteFence = {
      assertInSession: () => Promise.resolve(),
      assertHeld: () => Promise.resolve(),
    };

    /** A sweep that records the fence it runs under. */
    function fenceSeen() {
      const seen: Array<WriteFence | null> = [];
      const sweep = jest.fn(async () => {
        seen.push(currentWriteFence());
        await Promise.resolve();
        seen.push(currentWriteFence());
        return NOTHING_DONE;
      });
      return { seen, sweep };
    }

    afterEach(() => {
      registerSchedulerFenceSource(null);
      registerSchedulerLockHolder(null);
      jest.restoreAllMocks();
    });

    it('given SCHEDULER_LOCK_ENABLED unset > then the sweep runs with no fence and no fence source is asked', async () => {
      delete process.env.SCHEDULER_LOCK_ENABLED;
      process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
      const source = jest.fn(() => fence);
      registerSchedulerFenceSource(source);
      const { seen, sweep } = fenceSeen();
      const { cron } = makeCron(sweep);

      await cron.run();

      expect(sweep).toHaveBeenCalledWith({ apply: true });
      expect(seen).toEqual([null, null]);
      expect(source).not.toHaveBeenCalled();
    });

    it('given SCHEDULER_LOCK_ENABLED=1 and the lock held > then the sweep runs under the fence captured once, at the start of the run', async () => {
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
      registerSchedulerLockHolder(() => true);
      const source = jest.fn(() => fence);
      registerSchedulerFenceSource(source);
      const { seen, sweep } = fenceSeen();
      const { cron } = makeCron(sweep);

      await cron.run();

      expect(seen).toEqual([fence, fence]);
      expect(source).toHaveBeenCalledTimes(1);
      expect(currentWriteFence()).toBeNull();
    });

    it('given the fence refuses an ending > then the tick logs scheduler_fence_refused as a warning, not as a failed tick', async () => {
      process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const { cron, sweep } = makeCron(
        jest.fn().mockRejectedValue(new WriteFenceLostError()),
      );

      await expect(cron.run()).resolves.toBeUndefined();

      expect(sweep).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith({
        event: 'scheduler_fence_refused',
        job: 'payout_details_expiry',
        mode: 'apply',
      });
      expect(error).not.toHaveBeenCalled();
    });

    it('given the sweep ended on a refusal after some work > then the warning carries those counts', async () => {
      process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const soFar = { ...NOTHING_DONE, stamped: 2, noticed: 2, expired: 1 };
      const { cron } = makeCron(
        jest
          .fn()
          .mockRejectedValue(
            new PayoutDetailsExpiryFenceRefusedError(soFar as never),
          ),
      );

      await cron.run();

      expect(warn).toHaveBeenCalledWith({
        event: 'scheduler_fence_refused',
        job: 'payout_details_expiry',
        mode: 'apply',
        ...soFar,
      });
    });
  });
});
