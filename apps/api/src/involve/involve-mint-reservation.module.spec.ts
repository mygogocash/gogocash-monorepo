import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
  MongoInvolveMintReservationAdapter,
} from './involve-mint-reservation.mongo.adapter';
import { InvolveMintReservationPort } from './involve-mint-reservation.port';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { Deeplink } from './schemas/deeplink.schema';

/**
 * #6465 Part 7b: InvolveModule provides the mint reservation port on
 * MongoDB. Nothing injects it until Part 8 moves InvolveService onto it, and
 * CI boots no Nest app against a database, so the wiring is pinned here.
 */
describe('InvolveMintReservationPort wiring (#6465 Part 7b)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
    );
    expect(INVOLVE_MINT_RESERVATION_PORT_PROVIDER).toEqual({
      provide: InvolveMintReservationPort,
      useClass: MongoInvolveMintReservationAdapter,
    });
  });

  // #6465 Part 8 (binding review N2): the service takes the port as a
  // required argument, so a later edit cannot make it optional and let the
  // service boot without one. Index 7 follows the catalogue port (6); it was
  // 14 until #6465 Part 11 took the seven model arguments out.
  it('is a required argument of InvolveService, at index 7', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      InvolveService,
    ) as unknown[];

    expect(paramtypes[7]).toBe(InvolveMintReservationPort);
    expect(
      paramtypes.filter((type) => type === InvolveMintReservationPort),
    ).toHaveLength(1);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, InvolveService) ??
        []) as number[],
    ).not.toContain(7);
  });

  it('registers the Deeplink model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  it('resolves the port to the adapter over the injected Deeplink model, which reaches the reservations by name', async () => {
    const id = 'f'.repeat(64);
    const reservations = { findOne: jest.fn().mockResolvedValue(null) };
    const deeplinks = { db: { collection: jest.fn(() => reservations) } };
    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
        { provide: getModelToken(Deeplink.name), useValue: deeplinks },
      ],
    }).compile();

    const port = moduleRef.get(InvolveMintReservationPort);

    expect(port).toBeInstanceOf(MongoInvolveMintReservationAdapter);
    await expect(port.findById(id)).resolves.toBeNull();
    expect(deeplinks.db.collection).toHaveBeenCalledWith(
      'affiliate_mint_reservations',
    );
    expect(reservations.findOne).toHaveBeenCalledWith({ _id: id });
  });
});
