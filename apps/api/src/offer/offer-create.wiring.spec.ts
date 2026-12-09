import { readFileSync } from 'node:fs';
import path from 'node:path';

import 'reflect-metadata';
import {
  MODULE_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';

import {
  MongoOfferCreateAdapter,
  OFFER_CREATE_PORT_PROVIDER,
} from './offer-create.mongo.adapter';
import { OfferCreatePort } from './offer-create.port';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 16: OfferModule provides the admin offer create port. CI boots
 * no Nest app against a database, so the wiring is pinned here: a dropped
 * provider would leave the service's port undefined, and every create would
 * fail with a TypeError.
 *
 * The adapter takes one model, `Offer`. The constructor's token is compared
 * as written, and the resolve test gives the token its own stub and reads
 * which stub the adapter's field holds (#6770's review, L1).
 */
describe('Admin offer create wiring (#6463 Part 16)', () => {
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

  it('lists the offer create factory provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_CREATE_PORT_PROVIDER,
    );
    expect(OFFER_CREATE_PORT_PROVIDER).toEqual({
      provide: OfferCreatePort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(Offer.name), optional: true },
      ],
    });
  });

  it('registers the Offer model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('injects the Offer model, once, and nothing else', () => {
    expect(injectedTokensOf(MongoOfferCreateAdapter)).toEqual([
      getModelToken(Offer.name),
    ]);
  });

  it('asks for the port by type as a property of OfferService', () => {
    const properties = (
      (Reflect.getMetadata(PROPERTY_DEPS_METADATA, OfferService) ??
        []) as Array<{ key: string; type: unknown }>
    ).map((dep) => [dep.key, dep.type]);

    expect(properties).toContainEqual(['offerCreate', OfferCreatePort]);
  });

  it('keeps the constructor as it was: the port is not a constructor parameter', () => {
    const params = (Reflect.getMetadata('design:paramtypes', OfferService) ??
      []) as unknown[];
    expect(params).toHaveLength(7);
    expect(params).not.toContain(OfferCreatePort);
  });

  it('resolves the port from the module provider without a database, the Offer model in its field', async () => {
    const stub = { stub: Offer.name };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_CREATE_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: stub },
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferCreatePort);
      expect(port).toBeInstanceOf(MongoOfferCreateAdapter);
      expect((port as unknown as { offerModel: unknown }).offerModel).toBe(
        stub,
      );
    } finally {
      await moduleRef.close();
    }
  });

  describe("OfferService's source", () => {
    const source = readFileSync(
      path.join(__dirname, 'offer.service.ts'),
      'utf8',
    );
    /** `createAdminOffer`, from its signature to the next method's comment. */
    const createMethod = (() => {
      const start = source.indexOf('  async createAdminOffer(');
      const end = source.indexOf('  async getCategoryList(', start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      return source.slice(start, end);
    })();

    it('keeps createAdminOffer right after the programme delete', () => {
      expect(source.indexOf('  async createAdminOffer(')).toBeGreaterThan(
        source.indexOf('  async removeOffer('),
      );
    });

    it('holds no call on the offer model any more', () => {
      expect(source).not.toMatch(/\bthis\.offerModel\b/);
    });

    it('sends the create and the owner read through the port: no model and no query in createAdminOffer', () => {
      expect(createMethod).not.toMatch(/\bthis\.\w+Model\b/);
      expect(createMethod).not.toMatch(/\.(lean|session|read|exec|findById)\(/);
      expect(createMethod.match(/this\.offerCreate\.create\(/g)).toHaveLength(
        2,
      );
      expect(
        createMethod.match(/this\.offerCreate\.committedOffer\(/g),
      ).toHaveLength(1);
    });

    it('runs both fenced creates on the token, not on a session, and hands back the store duplicate', () => {
      expect(createMethod).toMatch(
        /this\.categoryIntegrity\s*\.withIntegrityMutationWithTx\(/,
      );
      expect(createMethod).toMatch(
        /this\.policyMediaWrite\s*\.executeWithTx\(/,
      );
      expect(createMethod).not.toMatch(/\.withIntegrityMutation\(/);
      expect(createMethod).not.toMatch(/\.execute\(/);
      expect(createMethod).not.toMatch(
        /\b(ClientSession|InSession|mongoSessionOf)\b/,
      );
      expect(createMethod).toMatch(/\.policyCategoryAssignment\(/);
      expect(createMethod).toMatch(/\.touchAttach\(/);
      expect(
        createMethod.match(/\.catch\(rethrowStoreDuplicate\)/g),
      ).toHaveLength(2);
    });
  });
});
