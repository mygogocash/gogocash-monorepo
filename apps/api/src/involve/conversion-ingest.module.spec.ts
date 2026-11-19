import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  CONVERSION_INGEST_PORT_PROVIDER,
  MongoConversionIngestAdapter,
} from './conversion-ingest.mongo.adapter';
import { ConversionIngestPort } from './conversion-ingest.port';
import { ConversionIngestService } from './conversion-ingest.service';
import { InvolveModule } from './involve.module';
import { Deeplink } from './schemas/deeplink.schema';

/**
 * #6466 Part 4: InvolveModule provides the port that ConversionIngestService
 * injects, non-optionally, for its catalogue and mint-evidence reads. CI boots
 * no Nest app against a database, so the wiring is pinned here.
 */
describe('ConversionIngestPort wiring (#6466 Part 4)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      CONVERSION_INGEST_PORT_PROVIDER,
    );
    expect(CONVERSION_INGEST_PORT_PROVIDER).toEqual({
      provide: ConversionIngestPort,
      useClass: MongoConversionIngestAdapter,
    });
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  describe('ConversionIngestService resolved with the real adapter over one stub per model', () => {
    const MEMBER = '6466a0000000000000000901';

    /** A lean read that answers `row`: `select` and `lean` return the same query. */
    const leanQuery = (row: unknown) => {
      const query = {
        select: () => query,
        lean: () => query,
        then: (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve(row).then(onFulfilled),
      };
      return query;
    };

    const stubs = () => ({
      offers: {
        findOne: jest.fn(() => leanQuery({ merchant_id: 77 })),
      },
      deeplinks: {
        exists: jest.fn(async () => ({ _id: 'link' })),
      },
    });

    async function resolve(models: ReturnType<typeof stubs>) {
      return Test.createTestingModule({
        providers: [
          ConversionIngestService,
          CONVERSION_INGEST_PORT_PROVIDER,
          { provide: getModelToken(Offer.name), useValue: models.offers },
          { provide: getModelToken(Deeplink.name), useValue: models.deeplinks },
          // A distinct stub for every other model the service injects, so a
          // token crossed with one of the two above fails a test by name.
          {
            provide: getModelToken(Conversion.name),
            useValue: { who: 'conversion' },
          },
          { provide: getModelToken(User.name), useValue: { who: 'user' } },
        ],
      }).compile();
    }

    it('resolves the service and the port without a database', async () => {
      const moduleRef = await resolve(stubs());
      try {
        expect(moduleRef.get(ConversionIngestPort)).toBeInstanceOf(
          MongoConversionIngestAdapter,
        );
        expect(moduleRef.get(ConversionIngestService)).toBeInstanceOf(
          ConversionIngestService,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the merchant of an offer on the Offer model and on no other', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        await expect(
          moduleRef.get(ConversionIngestService).resolveMerchantId(10),
        ).resolves.toBe(77);

        expect(models.offers.findOne.mock.calls).toEqual([
          [{ offer_id: 10, source: 'involve' }],
        ]);
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it("reads a member's tracking link on the Deeplink model and on no other", async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        await expect(
          moduleRef
            .get(ConversionIngestService)
            .hasIssuedMint(MEMBER, 10, 'optimise', 77),
        ).resolves.toBe(true);

        expect(models.deeplinks.exists).toHaveBeenCalledTimes(1);
        expect(models.offers.findOne).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    // The port takes only the networks the ingest mints for, and the adapter
    // reads any other source name as a plain equality, so the service's check
    // is what keeps a link of an unknown source from counting as a mint.
    it('reads no link and no catalogue row for a network the ingest does not mint for', async () => {
      const models = stubs();
      const moduleRef = await resolve(models);
      try {
        const service = moduleRef.get(ConversionIngestService);

        await expect(service.hasIssuedMint(MEMBER, 10, 'cj', 77)).resolves.toBe(
          false,
        );
        await expect(
          service.earliestIssuedMintAt(MEMBER, 10, 'cj', 77),
        ).resolves.toBeNull();
        await expect(
          service.issuedMintIds(MEMBER, 10, 'cj', 77),
        ).resolves.toEqual([]);
        expect(models.deeplinks.exists).not.toHaveBeenCalled();
        expect(models.offers.findOne).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });
  });
});
