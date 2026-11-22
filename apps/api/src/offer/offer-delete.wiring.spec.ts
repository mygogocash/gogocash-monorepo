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

import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MongoOfferDeleteAdapter,
  OFFER_DELETE_PORT_PROVIDER,
} from './offer-delete.mongo.adapter';
import { OfferDeletePort } from './offer-delete.port';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { MissionOrder } from './schemas/missing-order.schema';
import { Offer } from './schemas/offer.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';

/**
 * #6463 Part 17: OfferModule provides the programme delete port. CI boots no
 * Nest app against a database, so the wiring is pinned here: a dropped
 * provider would leave the service's port undefined, and every delete would
 * fail with a TypeError.
 *
 * The adapter takes eight models, in this order: `Offer`, `FavoriteOffer`,
 * `TopBrandConfig`, `SearchBoostRule`, `Conversion`, `TrackingTap`, `Deeplink`,
 * `MissionOrder`. A pair swapped, or one named twice, hands the adapter the
 * wrong collection and still compiles and boots. So the constructor's tokens
 * are compared as written, and the resolve test gives each token its own stub
 * and reads which stub each field of the adapter holds (#6770's review, L1).
 */
describe('Programme delete wiring (#6463 Part 17)', () => {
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

  /** The adapter's models, in constructor order, with the field each lands in. */
  const MODELS: Array<[string, string]> = [
    [Offer.name, 'offerModel'],
    [FavoriteOffer.name, 'favoriteOfferModel'],
    [TopBrandConfig.name, 'topBrandConfigModel'],
    [SearchBoostRule.name, 'searchBoostModel'],
    [Conversion.name, 'conversionModel'],
    [TrackingTap.name, 'trackingTapModel'],
    [Deeplink.name, 'deeplinkModel'],
    [MissionOrder.name, 'missionOrderModel'],
  ];

  it('lists the Mongo adapter as the programme delete port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_DELETE_PORT_PROVIDER,
    );
    expect(OFFER_DELETE_PORT_PROVIDER).toEqual({
      provide: OfferDeletePort,
      useClass: MongoOfferDeleteAdapter,
    });
  });

  it('registers the eight models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const [model] of MODELS) {
      expect(tokens).toContain(getModelToken(model));
    }
  });

  it('injects the eight models in that order, each once', () => {
    expect(injectedTokensOf(MongoOfferDeleteAdapter)).toEqual(
      MODELS.map(([model]) => getModelToken(model)),
    );
  });

  it('asks for the port by type as a property of OfferService, and for no TrackingTap model any more', () => {
    const properties = (
      (Reflect.getMetadata(PROPERTY_DEPS_METADATA, OfferService) ??
        []) as Array<{ key: string; type: unknown }>
    ).map((dep) => [dep.key, dep.type]);

    expect(properties).toContainEqual(['offerDelete', OfferDeletePort]);
    expect(properties.map(([key]) => key)).not.toContain('trackingTapModel');
  });

  it('resolves the port from the module provider without a database, each model in its own field', async () => {
    const stubs = Object.fromEntries(
      MODELS.map(([model]) => [model, { stub: model }]),
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_DELETE_PORT_PROVIDER,
        ...MODELS.map(([model]) => ({
          provide: getModelToken(model),
          useValue: stubs[model],
        })),
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferDeletePort);
      expect(port).toBeInstanceOf(MongoOfferDeleteAdapter);
      const held = port as unknown as Record<string, unknown>;
      for (const [model, field] of MODELS) {
        expect(held[field]).toBe(stubs[model]);
      }
    } finally {
      await moduleRef.close();
    }
  });

  describe("OfferService's source", () => {
    const source = readFileSync(
      path.join(__dirname, 'offer.service.ts'),
      'utf8',
    );
    /**
     * The three methods this Part moved: `removeOffer`,
     * `removeOfferWithIntegrity` and `assertOfferMayBeDeleted`, which sit
     * together before `createAdminOffer` (#6463 Part 16 moves that one).
     */
    const deleteMethods = (() => {
      const start = source.indexOf('  async removeOffer(');
      const end = source.indexOf('  async createAdminOffer(');
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      return source.slice(start, end);
    })();

    it('holds no call on the models only the delete used, nor the history filters', () => {
      expect(source).not.toMatch(
        /\bthis\.(favoriteOfferModel|topBrandConfigModel|missionOrderModel|trackingTapModel)\b/,
      );
      expect(source).not.toMatch(/\bofferHistoryFilters\b/);
    });

    it('sends every read and write of the delete through the port: no model and no query in its three methods', () => {
      expect(deleteMethods).toMatch(/async removeOfferWithIntegrity\(/);
      expect(deleteMethods).toMatch(/async assertOfferMayBeDeleted\(/);
      expect(deleteMethods).not.toMatch(/\bthis\.\w+Model\b/);
      expect(deleteMethods).not.toMatch(
        /\.(lean|session|read|exec|exists|findById|findOneAndDelete|deleteOne|deleteMany|updateOne)\(/,
      );
    });

    it('runs the fenced delete on the token, not on a session', () => {
      expect(deleteMethods).toMatch(
        /this\.categoryIntegrity\s*\.withIntegrityMutationWithTx\(/,
      );
      expect(deleteMethods).not.toMatch(/\.withIntegrityMutation\(/);
      expect(deleteMethods).not.toMatch(/\bClientSession\b/);
    });
  });
});
