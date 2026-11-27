import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import { ADAPTER_CASES } from './testing/brand-pages-adapter-calls';
import {
  callText,
  FakeBrandPagesStore,
} from './testing/fake-brand-pages-models';

/**
 * #6402 Part 40a, step 4 at the model: every method of
 * `MongoBrandPagesAdapter` sends the call `BrandPagesService` sent on main
 * before the move, call for call: the same model and method, the same
 * arguments in the same key order (and the same number of them: the legacy
 * Brand info write passes no options at all), and the same chain (`.lean()`,
 * `.exec()`, or the query awaited as it is). The expected calls are written
 * out from main's code in `testing/brand-pages-adapter-calls.ts`; the
 * recordings (`brand-pages.recorded.mongo.spec.ts`) pin the driver commands of
 * the six routes on a real replica set.
 */
describe('MongoBrandPagesAdapter calls (#6402 Part 40a)', () => {
  const store = FakeBrandPagesStore.working();
  const port = new MongoBrandPagesAdapter(
    store.offerModel as never,
    store.brandModel as never,
    store.couponModel as never,
    store.feeRateModel as never,
  );

  beforeEach(() => store.reset());

  it.each(ADAPTER_CASES.map((c) => [c.name, c] as const))(
    '%s',
    async (_name, c) => {
      if (c.inRun) {
        await new MongoTransactionAdapter(store.connection as never).run((tx) =>
          c.run(port, tx).then(() => undefined),
        );
      } else {
        await c.run(port, null);
      }

      expect(
        store.calls.map(({ model, method, text, chain }) => ({
          model,
          method,
          text,
          chain: chain.map(([step]) => step),
        })),
      ).toEqual(
        c.calls().map(({ model, method, args, chain }) => ({
          model,
          method,
          text: callText(args),
          chain,
        })),
      );
    },
  );

  it('covers every method of the port', () => {
    const methods = Object.getOwnPropertyNames(
      MongoBrandPagesAdapter.prototype,
    ).filter((name) => name !== 'constructor');
    const named = new Set(
      ADAPTER_CASES.map((c) => c.name.split(':')[0].split(' ')[0]),
    );
    expect([...named].sort()).toEqual([...methods].sort());
  });
});
