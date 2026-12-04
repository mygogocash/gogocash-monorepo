import type { FakeOfferStore } from 'src/offer/testing/fake-offer-store';

/**
 * A category model for the brand category list contract's time-bound cases
 * on the in-memory fake (#6464 Part 2). It answers as the fake store it wraps,
 * after `readMs` of simulated store time: a read whose `maxTimeMS` is shorter
 * than that fails with MongoDB's MaxTimeMSExpired (code 50), and a read with no
 * bound, or a long enough one, answers in full. Nothing sleeps, so the fake
 * leg stays fast, and a dropped or changed bound changes the answer as it does
 * on the real server.
 */
export function timedFakeCategoryModel(
  store: FakeOfferStore,
  readMs: number,
): unknown {
  const inner = store.model as {
    find(filter?: unknown): Record<string, (...args: unknown[]) => unknown>;
  };
  return {
    find(filter?: unknown) {
      const query = inner.find(filter);
      let bound: number | undefined;
      const run = (): Promise<unknown> =>
        bound !== undefined && bound < readMs
          ? Promise.reject(
              Object.assign(new Error('operation exceeded time limit'), {
                code: 50,
                codeName: 'MaxTimeMSExpired',
              }),
            )
          : (query.exec() as Promise<unknown>);
      const timed: Record<string, unknown> = {
        maxTimeMS(ms: number) {
          bound = ms;
          query.maxTimeMS(ms);
          return timed;
        },
        exec: run,
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => run().then(onFulfilled, onRejected),
      };
      for (const method of ['select', 'sort', 'lean']) {
        timed[method] = (...args: unknown[]) => {
          query[method](...args);
          return timed;
        };
      }
      return timed;
    },
  };
}
