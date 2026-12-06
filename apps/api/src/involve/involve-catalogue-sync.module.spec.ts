import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
  MongoInvolveCatalogueSyncAdapter,
} from './involve-catalogue-sync.mongo.adapter';
import { InvolveCatalogueSyncPort } from './involve-catalogue-sync.port';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';

/**
 * #6465 Part 9: InvolveModule provides the catalogue-sync port on MongoDB.
 * InvolveService injects it since Part 10, and CI boots no Nest app against a
 * database, so the wiring is pinned here.
 */
describe('InvolveCatalogueSyncPort wiring (#6465 Part 9)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
    );
    expect(INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER).toEqual({
      provide: InvolveCatalogueSyncPort,
      useClass: MongoInvolveCatalogueSyncAdapter,
    });
  });

  // #6465 Part 10: the service takes the port as a required argument, so a
  // later edit cannot make it optional and let the service boot without one.
  // Index 8 follows the mint reservation port (7); it was 15 until #6465
  // Part 11 took the seven model arguments out.
  it('is a required argument of InvolveService, at index 8', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      InvolveService,
    ) as unknown[];

    expect(paramtypes[8]).toBe(InvolveCatalogueSyncPort);
    expect(
      paramtypes.filter((type) => type === InvolveCatalogueSyncPort),
    ).toHaveLength(1);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, InvolveService) ??
        []) as number[],
    ).not.toContain(8);
  });

  it('registers the Offer and FeeRate models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(FeeRate.name));
  });

  it('resolves the port with distinct Offer and FeeRate models', async () => {
    const lean = jest.fn().mockResolvedValue(null);
    const offers = { findOne: jest.fn(() => ({ lean })) };
    const feeRates = {
      findOne: () => ({ lean: async () => ({ system: 12 }) }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offers },
        { provide: getModelToken(FeeRate.name), useValue: feeRates },
      ],
    }).compile();

    const port = moduleRef.get(InvolveCatalogueSyncPort);

    expect(port).toBeInstanceOf(MongoInvolveCatalogueSyncAdapter);
    await expect(port.findImportedOffer(7)).resolves.toBeNull();
    expect(offers.findOne).toHaveBeenCalledWith(
      {
        source: { $in: ['involve', null] },
        $or: [{ offer_id: 7 }, { provider_offer_id: 7 }],
      },
      expect.any(Object),
    );

    const feeSwitch = process.env.PROGRAM_MANUAL_FEE_ENABLED;
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    try {
      await expect(port.manualFeePercent()).resolves.toBe(12);
    } finally {
      if (feeSwitch === undefined)
        delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      else process.env.PROGRAM_MANUAL_FEE_ENABLED = feeSwitch;
    }
  });
});
