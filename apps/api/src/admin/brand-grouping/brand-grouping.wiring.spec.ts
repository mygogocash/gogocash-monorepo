import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  BRAND_GROUPING_PORT_PROVIDER,
  MongoBrandGroupingAdapter,
} from './brand-grouping.mongo.adapter';
import { BrandGroupingPort } from './brand-grouping.port';
import { BrandGrouping } from './brand-grouping.schema';
import {
  ADAPTER_CASES,
  FROZEN_AT,
} from './testing/brand-grouping-adapter-calls';
import { FakeBrandGroupingStore } from './testing/fake-brand-grouping-models';

/**
 * #6402 Part 37: the wiring of `BrandGroupingPort`. Nest builds the adapter
 * from its provider, each of the four model tokens answered by its own
 * stand-in (the fake store's four models, which name themselves in a log), so
 * an adapter whose `@InjectModel` tokens are crossed reaches the wrong model
 * and fails here: every method must reach exactly the models its calls name,
 * and no other.
 */
describe('BrandGroupingPort wiring (#6402 Part 37)', () => {
  let store: FakeBrandGroupingStore;
  let port: BrandGroupingPort;

  beforeEach(async () => {
    jest.useFakeTimers({
      now: FROZEN_AT,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    store = FakeBrandGroupingStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        BRAND_GROUPING_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
        { provide: getModelToken(Brand.name), useValue: store.brandModel },
        {
          provide: getModelToken(BrandGrouping.name),
          useValue: store.groupingModel,
        },
        {
          provide: getModelToken(BrandRoute.name),
          useValue: store.routeModel,
        },
      ],
    }).compile();
    port = moduleRef.get(BrandGroupingPort);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('provides the MongoDB adapter for the port', () => {
    expect(port).toBeInstanceOf(MongoBrandGroupingAdapter);
    expect(BRAND_GROUPING_PORT_PROVIDER).toMatchObject({
      provide: BrandGroupingPort,
    });
    expect('useFactory' in BRAND_GROUPING_PORT_PROVIDER).toBe(true);
  });

  it.each(ADAPTER_CASES.map((c) => [c.name, c] as const))(
    '%s reaches the models its calls name, and no other',
    async (_name, c) => {
      const prepared = await c.prepare?.(store, port);
      store.clear();

      await c.run(port, null, prepared);

      const reached = [...new Set(store.calls.map((call) => call.model))];
      const named = [
        ...new Set(c.calls(false, prepared).map((call) => call.model)),
      ];
      expect(reached.sort()).toEqual(named.sort());
      expect(reached.length).toBeGreaterThan(0);
    },
  );
});
