import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MISSING_ORDER_CLAIM_PORT_PROVIDER,
  MongoMissingOrderClaimAdapter,
} from './missing-order-claim.mongo.adapter';
import { MissingOrderClaimPort } from './missing-order-claim.port';
import { OfferModule } from './offer.module';
import { MissionOrder } from './schemas/missing-order.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 12: OfferModule provides the claims port OfferService reads and
 * writes missing-order claims through. CI boots no Nest app against a
 * database, so the wiring is pinned here: a dropped provider would leave the
 * service's port undefined and both claim routes would fail.
 *
 * The adapter takes five models, in this order: `MissionOrder`, `Offer`,
 * `User`, `TrackingTap`, `Conversion` (#6463 Part 18). A pair of them
 * swapped, or one named twice, hands the
 * adapter the wrong collection and still compiles, boots and answers. So the
 * constructor's tokens are compared as written, and the resolve test gives
 * each token its own stub and reads which stub each field of the adapter holds
 * (the lesson of #6770's review, L1).
 */
describe('Missing-order claims wiring (#6463 Part 12)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  /**
   * The tokens a class asks for in its constructor, in parameter order. Nest
   * lists them last parameter first (the parameter decorators run in that
   * order), so the list is sorted by `index`.
   */
  const injectedTokensOf = (cls: unknown): unknown[] =>
    (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
        index: number;
        param: unknown;
      }[]
    )
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((dep) => dep.param);

  it('lists the claims port factory provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      MISSING_ORDER_CLAIM_PORT_PROVIDER,
    );
    expect(MISSING_ORDER_CLAIM_PORT_PROVIDER).toEqual({
      provide: MissingOrderClaimPort,
      useFactory: expect.any(Function),
      inject: [
        { token: expect.anything(), optional: true },
        { token: expect.anything(), optional: true },
        { token: expect.anything(), optional: true },
        { token: expect.anything(), optional: true },
        { token: expect.anything(), optional: true },
        { token: expect.anything(), optional: true },
      ],
    });
  });

  it('registers the five models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const model of [MissionOrder, Offer, User, TrackingTap, Conversion]) {
      expect(tokens).toContain(getModelToken(model.name));
    }
  });

  it('injects the claims, offers, users, taps and conversions models in that order, each once', () => {
    expect(injectedTokensOf(MongoMissingOrderClaimAdapter)).toEqual([
      getModelToken(MissionOrder.name),
      getModelToken(Offer.name),
      getModelToken(User.name),
      getModelToken(TrackingTap.name),
      getModelToken(Conversion.name),
    ]);
  });

  it('resolves the port from the module provider without a database, each model in its own field', async () => {
    const stubs = {
      missionOrderModel: { stub: 'MissionOrder' },
      offerModel: { stub: 'Offer' },
      userModel: { stub: 'User' },
      trackingTapModel: { stub: 'TrackingTap' },
      conversionModel: { stub: 'Conversion' },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        MISSING_ORDER_CLAIM_PORT_PROVIDER,
        {
          provide: getModelToken(MissionOrder.name),
          useValue: stubs.missionOrderModel,
        },
        { provide: getModelToken(Offer.name), useValue: stubs.offerModel },
        { provide: getModelToken(User.name), useValue: stubs.userModel },
        {
          provide: getModelToken(TrackingTap.name),
          useValue: stubs.trackingTapModel,
        },
        {
          provide: getModelToken(Conversion.name),
          useValue: stubs.conversionModel,
        },
      ],
    }).compile();

    try {
      const port = moduleRef.get(MissingOrderClaimPort);
      expect(port).toBeInstanceOf(MongoMissingOrderClaimAdapter);
      const held = port as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });
});
