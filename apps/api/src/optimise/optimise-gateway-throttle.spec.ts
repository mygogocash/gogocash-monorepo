import { BadGatewayException, Logger } from '@nestjs/common';
import {
  MemoryRateLimitHitStore,
  type RateLimitHitStore,
} from 'src/auth/rate-limit.store';
import { OptimiseGatewayThrottle } from './optimise-gateway-throttle';

/**
 * A fake clock whose sleep advances time, so waits are observable and
 * instant.
 */
function fakeClock(start = 1_000_000) {
  let now = start;
  const sleep = jest.fn(async (ms: number) => {
    now += ms;
  });
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    sleep,
  };
}

function throttleOver(
  store: RateLimitHitStore | undefined,
  clock: ReturnType<typeof fakeClock>,
) {
  return new OptimiseGatewayThrottle({
    store: () => store,
    now: clock.now,
    sleep: clock.sleep,
    random: () => 0,
  });
}

async function busyResponse(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadGatewayException);
  return (error as BadGatewayException).getResponse();
}

describe('OptimiseGatewayThrottle', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('with the shared store', () => {
    it('consumes from the account-wide optimise:gateway bucket, 5 per 60s', async () => {
      const clock = fakeClock();
      const store = {
        tryConsume: jest.fn().mockResolvedValue({ allowed: true, recent: [] }),
      };
      const throttle = throttleOver(store, clock);

      await throttle.acquire('interactive');

      expect(store.tryConsume).toHaveBeenCalledWith(
        'optimise:gateway',
        clock.now(),
        60_000,
        5,
      );
    });

    it('given an empty bucket > then an interactive call fails fast with the retryable upstream error and never sleeps', async () => {
      const clock = fakeClock();
      const throttle = throttleOver(new MemoryRateLimitHitStore(), clock);
      for (let i = 0; i < 5; i += 1) await throttle.acquire('interactive');

      await expect(
        busyResponse(throttle.acquire('interactive')),
      ).resolves.toEqual({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode: 429,
      });
      expect(clock.sleep).not.toHaveBeenCalled();
    });

    it('given two instances on one store > then they share one 5-per-minute budget', async () => {
      const clock = fakeClock();
      const shared = new MemoryRateLimitHitStore(new Map());
      const web = throttleOver(shared, clock);
      const worker = throttleOver(shared, clock);

      await web.acquire('interactive');
      await web.acquire('interactive');
      await web.acquire('interactive');
      await worker.acquire('interactive');
      await worker.acquire('interactive');

      await expect(
        busyResponse(web.acquire('interactive')),
      ).resolves.toMatchObject({
        upstreamStatusCode: 429,
      });
      await expect(
        busyResponse(worker.acquire('interactive')),
      ).resolves.toMatchObject({
        upstreamStatusCode: 429,
      });

      clock.advance(60_001);
      await expect(web.acquire('interactive')).resolves.toBeUndefined();
    });

    it('given a background job on another instance > then customers keep three slots a minute', async () => {
      const clock = fakeClock();
      const shared = new MemoryRateLimitHitStore(new Map());
      const worker = throttleOver(shared, clock);
      const web = throttleOver(shared, clock);

      await worker.acquire('background');
      await worker.acquire('background');

      await web.acquire('interactive');
      await web.acquire('interactive');
      await web.acquire('interactive');
      await expect(
        busyResponse(web.acquire('interactive')),
      ).resolves.toMatchObject({
        upstreamStatusCode: 429,
      });
    });

    it('given customers already used two slots > then a background call waits until a slot ages out, then consumes', async () => {
      const clock = fakeClock();
      const shared = new MemoryRateLimitHitStore(new Map());
      const web = throttleOver(shared, clock);
      const worker = throttleOver(shared, clock);
      const firstHit = clock.now();
      await web.acquire('interactive');
      clock.advance(5_000);
      await web.acquire('interactive');

      await worker.acquire('background');

      expect(clock.sleep).toHaveBeenCalled();
      // It resumes only once the oldest customer hit left the window.
      expect(clock.now()).toBeGreaterThan(firstHit + 60_000);
      expect(clock.now()).toBeLessThan(firstHit + 60_000 + 5_000);
      expect(shared.peek('optimise:gateway', clock.now(), 60_000)).toHaveLength(
        2,
      );
    });

    it('backs off exponentially while the shared store keeps denying', async () => {
      const clock = fakeClock();
      const store = {
        tryConsume: jest
          .fn()
          .mockResolvedValueOnce({ allowed: false, recent: [] })
          .mockResolvedValueOnce({ allowed: false, recent: [] })
          .mockResolvedValueOnce({ allowed: false, recent: [] })
          .mockResolvedValue({ allowed: true, recent: [] }),
      };
      const throttle = throttleOver(store, clock);

      await throttle.acquire('background');

      expect(clock.sleep.mock.calls.map(([ms]) => ms)).toEqual([
        1_000, 2_000, 4_000,
      ]);
      // Background asks for a slot below its own ceiling of 2.
      expect(store.tryConsume).toHaveBeenLastCalledWith(
        'optimise:gateway',
        clock.now(),
        60_000,
        2,
      );
    });

    it('given the bucket stays full for ten minutes > then a background call gives up with the retryable error', async () => {
      const clock = fakeClock();
      const store = {
        tryConsume: jest.fn(async () => ({
          allowed: false,
          recent: [clock.now(), clock.now()],
        })),
      };
      const throttle = throttleOver(store, clock);
      const started = clock.now();

      await expect(
        busyResponse(throttle.acquire('background')),
      ).resolves.toEqual({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode: 429,
      });
      expect(clock.now() - started).toBeLessThanOrEqual(10 * 60_000);
    });
  });

  describe('when Mongo is unavailable', () => {
    it('falls back to per-process pacing (12s apart, sleeping as before) and logs it', async () => {
      const clock = fakeClock();
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const store = {
        tryConsume: jest
          .fn()
          .mockRejectedValue(new Error('connect mongodb://svc:hunter2@db')),
      };
      const throttle = throttleOver(store, clock);

      await throttle.acquire('interactive');
      expect(clock.sleep).not.toHaveBeenCalled();
      await throttle.acquire('interactive');
      expect(clock.sleep).toHaveBeenCalledTimes(1);
      expect(clock.sleep.mock.calls[0][0]).toBe(12_000);

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('per-process pacing'),
      );
      // Logged once per minute, error name only (a driver message can carry
      // the connection string).
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.join(' ')).not.toContain('hunter2');
    });

    it('given no shared store is installed > then paces per process', async () => {
      const clock = fakeClock();
      const throttle = throttleOver(undefined, clock);

      await throttle.acquire('background');
      clock.advance(2_000);
      await throttle.acquire('background');

      expect(clock.sleep).toHaveBeenCalledWith(10_000);
    });
  });
});
