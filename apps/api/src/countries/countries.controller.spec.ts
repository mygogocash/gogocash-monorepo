import 'reflect-metadata';

import { Test } from '@nestjs/testing';

import { CountriesController } from './countries.controller';
import { MongoCountriesAdapter } from './countries.mongo.adapter';
import { CountriesService } from './countries.service';

const GUARDS_METADATA = '__guards__';

describe('CountriesController', () => {
  it('carries no guard, so a signed-out device can read the registry', async () => {
    await Test.createTestingModule({
      controllers: [CountriesController],
      providers: [
        {
          provide: CountriesService,
          useValue: {
            listPublic: jest.fn().mockResolvedValue({ countries: [] }),
          },
        },
      ],
    }).compile();
    const classGuards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        CountriesController,
      ) as unknown[]) ?? [];
    const methodGuards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        CountriesController.prototype.list,
      ) as unknown[]) ?? [];
    expect([...classGuards, ...methodGuards]).toEqual([]);
  });

  /*
   * GET /countries needs no login. A row an admin created stores
   * `updated_by` (the admin id); the public list answers with the
   * CountryRecord fields the app reads and nothing else. GET /admin/countries
   * keeps the editor behind admin auth.
   */
  it('list > given a country an admin created > then the serialised list names no admin', async () => {
    const adminId = '6650a1b2c3d4e5f6a7b8c9d0';
    const entryModel = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([
              {
                _id: '6650a1b2c3d4e5f6a7b8c9d1',
                iso2: 'ID',
                name: 'Indonesia',
                timezone: 'Asia/Jakarta',
                locale_ids: ['en'],
                payout_rails: ['crypto'],
                fee_lane: 'USD',
                updated_at: new Date('2026-10-01T00:00:00.000Z'),
                updated_by: adminId,
                __v: 0,
              },
            ]),
          }),
        }),
      }),
    };
    const service = new CountriesService(
      new MongoCountriesAdapter(entryModel as never),
      {} as never,
      {} as never,
    );
    const controller = new CountriesController(service);

    const json = JSON.parse(JSON.stringify(await controller.list()));

    expect(json).toEqual({
      countries: [
        {
          iso2: 'ID',
          name: 'Indonesia',
          timezone: 'Asia/Jakarta',
          locale_ids: ['en'],
          payout_rails: ['crypto'],
          fee_lane: 'USD',
        },
      ],
    });
    expect(JSON.stringify(json)).not.toContain(adminId);
    await expect(service.list()).resolves.toEqual({
      countries: [expect.objectContaining({ updated_by: adminId })],
    });
  });
});
