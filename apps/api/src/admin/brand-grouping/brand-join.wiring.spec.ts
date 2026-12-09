import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  BRAND_JOIN_PORT_PROVIDER,
  MongoBrandJoinAdapter,
} from './brand-join.mongo.adapter';
import { BrandJoinPort } from './brand-join.port';
import { BrandJoin } from './brand-join.schema';
import {
  FROZEN_AT,
  JOIN_ADAPTER_CASES,
} from './testing/brand-join-adapter-calls';
import { FakeBrandJoinStore } from './testing/fake-brand-join-models';

/**
 * #6402 Part 38: the wiring of `BrandJoinPort`. Nest builds the adapter from
 * its provider, each of the four model tokens answered by its own stand-in
 * (the fake store's four models, which name themselves in a log), so an
 * adapter whose `@InjectModel` tokens are crossed reaches the wrong model and
 * fails here: every method must reach exactly the models its calls name, and
 * no other.
 */
describe('BrandJoinPort wiring (#6402 Part 38)', () => {
  let store: FakeBrandJoinStore;
  let port: BrandJoinPort;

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
    store = FakeBrandJoinStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        BRAND_JOIN_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
        { provide: getModelToken(Brand.name), useValue: store.brandModel },
        { provide: getModelToken(BrandJoin.name), useValue: store.joinModel },
        {
          provide: getModelToken(BrandRoute.name),
          useValue: store.routeModel,
        },
      ],
    }).compile();
    port = moduleRef.get(BrandJoinPort);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('provides the MongoDB adapter for the port', () => {
    expect(port).toBeInstanceOf(MongoBrandJoinAdapter);
    expect(BRAND_JOIN_PORT_PROVIDER).toMatchObject({
      provide: BrandJoinPort,
    });
    expect('useFactory' in BRAND_JOIN_PORT_PROVIDER).toBe(true);
  });

  it.each(JOIN_ADAPTER_CASES.map((c) => [c.name, c] as const))(
    '%s reaches the models its calls name, and no other',
    async (_name, c) => {
      store.clear();

      await c.run(port, null);

      const reached = [...new Set(store.calls.map((call) => call.model))];
      const named = [...new Set(c.calls(false).map((call) => call.model))];
      expect(reached.sort()).toEqual(named.sort());
      expect(reached.length).toBeGreaterThan(0);
      // And the very calls: the right model answering the right query.
      expect(store.calls).toEqual(c.calls(false));
    },
  );
});
