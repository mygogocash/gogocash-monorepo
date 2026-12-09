import { readFileSync } from 'node:fs';
import path from 'node:path';

import 'reflect-metadata';
import {
  MODULE_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import {
  MongoOfferCouponWriteAdapter,
  OFFER_COUPON_WRITE_PORT_PROVIDER,
} from './offer-coupon-write.mongo.adapter';
import { OfferCouponWritePort } from './offer-coupon-write.port';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 15: OfferModule provides the coupon write port and the
 * transaction port the coupon create, edit and archive run through. CI boots
 * no Nest app against a database, so the wiring is pinned here: a dropped
 * provider would leave the service's port undefined, and every coupon save
 * would fail with a TypeError.
 *
 * The adapter takes two models, in this order: `Coupon`, then `Offer`. A pair
 * swapped, or one named twice, hands the adapter the wrong collection and
 * still compiles and boots. So the constructor's tokens are compared as
 * written, and the resolve test gives each token its own stub and reads which
 * stub each field of the adapter holds (#6770's review, L1).
 */
describe('Coupon writes wiring (#6463 Part 15)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  /** The tokens a class asks for in its constructor, in parameter order. */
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

  it('lists the coupon write factory provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_COUPON_WRITE_PORT_PROVIDER,
    );
    expect(OFFER_COUPON_WRITE_PORT_PROVIDER).toEqual({
      provide: OfferCouponWritePort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(Coupon.name), optional: true },
        { token: getModelToken(Offer.name), optional: true },
      ],
    });
  });

  it('lists the transaction port provider, and imports DataAccessModule for its pool', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      TRANSACTION_PORT_PROVIDER,
    );
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const model of [Coupon, Offer]) {
      expect(tokens).toContain(getModelToken(model.name));
    }
  });

  it('injects the coupon and the offer model in that order, each once', () => {
    expect(injectedTokensOf(MongoOfferCouponWriteAdapter)).toEqual([
      getModelToken(Coupon.name),
      getModelToken(Offer.name),
    ]);
  });

  it('asks for the coupon write port and the transaction port by type, as properties of OfferService', () => {
    const properties = (
      (Reflect.getMetadata(PROPERTY_DEPS_METADATA, OfferService) ??
        []) as Array<{ key: string; type: unknown }>
    ).map((dep) => [dep.key, dep.type]);

    expect(properties).toContainEqual(['couponWrites', OfferCouponWritePort]);
    expect(properties).toContainEqual(['transactions', TransactionPort]);
  });

  it('resolves the port from the module provider without a database, each model in its own field', async () => {
    const stubs = {
      couponModel: { stub: 'Coupon' },
      offerModel: { stub: 'Offer' },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_COUPON_WRITE_PORT_PROVIDER,
        { provide: getModelToken(Coupon.name), useValue: stubs.couponModel },
        { provide: getModelToken(Offer.name), useValue: stubs.offerModel },
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferCouponWritePort);
      expect(port).toBeInstanceOf(MongoOfferCouponWriteAdapter);
      const held = port as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves the transaction port to the Mongo adapter while DATA_STORE is unset', async () => {
    const previous = process.env.DATA_STORE;
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        TRANSACTION_PORT_PROVIDER,
        { provide: getConnectionToken(), useValue: {} },
      ],
    }).compile();
    try {
      expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
        MongoTransactionAdapter,
      );
    } finally {
      await moduleRef.close();
      if (previous !== undefined) process.env.DATA_STORE = previous;
    }
  });

  describe("OfferService's source", () => {
    const source = readFileSync(
      path.join(__dirname, 'offer.service.ts'),
      'utf8',
    );

    it('holds no call on the coupon model: every coupon write and read goes through a port', () => {
      expect(source).not.toMatch(/\bthis\.couponModel\b/);
    });

    it('passes the TransactionToken straight to appendRequiredInTx with zero mongoSessionOf calls (#6402)', () => {
      expect(source.match(/\bmongoSessionOf\(/g) ?? []).toHaveLength(0);
      expect(source).not.toMatch(/\.startSession\(|\.withTransaction\(/);
    });
  });
});
