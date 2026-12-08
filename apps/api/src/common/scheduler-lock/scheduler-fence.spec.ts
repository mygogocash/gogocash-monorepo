import type { ClientSession } from 'mongoose';

import {
  type WriteFence,
  WriteFenceLostError,
  captureSchedulerFence,
  currentWriteFence,
  registerSchedulerFenceSource,
  runWithWriteFence,
} from './scheduler-fence';

/**
 * #6358 Part 2, S review: the fence's registry and carrier, with no database.
 * Everything that needs the lock record is in `scheduler-fence.mongo.spec.ts`;
 * these run in CI.
 */
const passes = (): WriteFence => ({
  assertInSession: () => Promise.resolve(),
  assertHeld: () => Promise.resolve(),
});

describe('scheduler write fence, no database (#6358 Part 2)', () => {
  beforeEach(() => {
    process.env.SCHEDULER_LOCK_ENABLED = '1';
  });

  afterEach(() => {
    registerSchedulerFenceSource(null);
    delete process.env.SCHEDULER_LOCK_ENABLED;
  });

  it('a fence source that throws gives a fence that refuses, not null', async () => {
    registerSchedulerFenceSource(() => {
      throw new Error('source failed');
    });

    const fence = captureSchedulerFence();
    expect(fence).not.toBeNull();
    await expect(fence!.assertInSession({} as ClientSession)).rejects.toThrow(
      WriteFenceLostError,
    );
    await expect(
      fence!.assertInTransaction!({ kind: 'transaction-token' }),
    ).rejects.toThrow(WriteFenceLostError);
    await expect(fence!.assertHeld()).rejects.toThrow(WriteFenceLostError);
  });

  it('a source removes only itself, never a source registered after it', async () => {
    const first = passes();
    const second = passes();
    const removeFirst = registerSchedulerFenceSource(() => first);
    const removeSecond = registerSchedulerFenceSource(() => second);

    removeFirst();
    expect(captureSchedulerFence()).toBe(second);

    removeSecond();
    const left = captureSchedulerFence();
    expect(left).not.toBe(second);
    await expect(left!.assertHeld()).rejects.toThrow(WriteFenceLostError);
  });

  it('the carrier does not leak the fence to the caller', async () => {
    const fence = passes();
    expect(currentWriteFence()).toBeNull();

    runWithWriteFence(fence, () => undefined);
    expect(currentWriteFence()).toBeNull();

    await runWithWriteFence(fence, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(currentWriteFence()).toBe(fence);
    });
    expect(currentWriteFence()).toBeNull();
  });
});
