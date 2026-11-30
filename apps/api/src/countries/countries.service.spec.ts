import { ConflictException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import {
  COMPILED_COUNTRIES,
  COUNTRY_ALREADY_EXISTS_MESSAGE,
  SEEDED_COUNTRIES,
} from '@gogocash/contracts';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { COUNTRIES_PORT_PROVIDER } from './countries.mongo.adapter';
import type { CountriesPort } from './countries.port';
import { COUNTRY_SEED_ACTOR, CountriesService } from './countries.service';
import { CountryEntry } from './schemas/country.schema';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.com', role: 'superadmin' };

describe('CountriesService', () => {
  let service: CountriesService;
  let entryModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
    bulkWrite: jest.Mock;
    create: jest.Mock;
  };
  let activity: { append: jest.Mock };

  const stored = (rows: unknown[]) => {
    entryModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        lean: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(rows) }),
      }),
    });
  };

  beforeEach(async () => {
    entryModel = {
      find: jest.fn(),
      findOne: jest.fn().mockReturnValue({
        lean: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
      }),
      updateOne: jest.fn().mockResolvedValue({}),
      bulkWrite: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    };
    stored([]);
    activity = { append: jest.fn().mockResolvedValue(undefined) };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        CountriesService,
        COUNTRIES_PORT_PROVIDER,
        { provide: getModelToken(CountryEntry.name), useValue: entryModel },
        {
          provide: getModelToken(AdminRegion.name),
          useValue: {
            updateOne: jest.fn().mockReturnValue({ exec: jest.fn() }),
          },
        },
        { provide: AdminActivityService, useValue: activity },
      ],
    }).compile();

    service = moduleRef.get(CountriesService);
  });

  it('compiled seed > given PH and LA > then identity locale packs fil and lo are attached', () => {
    expect(
      COMPILED_COUNTRIES.find((country) => country.iso2 === 'PH')?.locale_ids,
    ).toEqual(['en', 'fil']);
    expect(
      COMPILED_COUNTRIES.find((country) => country.iso2 === 'LA')?.locale_ids,
    ).toEqual(['en', 'lo']);
  });

  it('list > given an empty collection > then answers with compiled launch markets plus identity tenants', async () => {
    await expect(service.list()).resolves.toEqual({
      countries: [...SEEDED_COUNTRIES],
    });
  });

  it('list > given a recorded ID row > then includes it and does not fold unknown to TH', async () => {
    stored([
      ...COMPILED_COUNTRIES,
      {
        iso2: 'ID',
        name: 'Indonesia',
        timezone: 'Asia/Jakarta',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
        updated_by: ACTOR.id,
      },
    ]);

    const { countries } = await service.list();
    expect(countries.map((row) => row.iso2)).toEqual([
      'TH',
      'VN',
      'PH',
      'LA',
      'ID',
    ]);
    expect(countries.find((row) => row.iso2 === 'ID')?.name).toBe('Indonesia');
  });

  it('create > given a new iso2 > then inserts one row', async () => {
    stored([
      ...COMPILED_COUNTRIES,
      {
        iso2: 'ID',
        name: 'Indonesia',
        timezone: 'Asia/Jakarta',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
      },
    ]);

    await service.create(
      {
        iso2: 'id',
        name: 'Indonesia',
        timezone: 'Asia/Jakarta',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
      },
      ACTOR,
    );

    expect(entryModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        iso2: 'ID',
        name: 'Indonesia',
        timezone: 'Asia/Jakarta',
        fee_lane: 'USD',
        updated_by: ACTOR.id,
      }),
    );
    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'country.created',
        entity_id: 'ID',
      }),
    );
  });

  it('create > given a duplicate iso2 > then 409', async () => {
    entryModel.findOne.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ iso2: 'VN' }),
      }),
    });

    await expect(
      service.create(
        {
          iso2: 'VN',
          name: 'Vietnam',
          timezone: 'Asia/Ho_Chi_Minh',
          locale_ids: ['en', 'vi'],
          payout_rails: ['crypto'],
          fee_lane: 'USD',
        },
        ACTOR,
      ),
    ).rejects.toThrow(COUNTRY_ALREADY_EXISTS_MESSAGE);
    expect(entryModel.create).not.toHaveBeenCalled();
  });

  it('assertRegistered > given a registered ISO-2 > then returns the canonical code', async () => {
    stored([...COMPILED_COUNTRIES]);
    await expect(service.assertRegistered('vn')).resolves.toBe('VN');
  });

  it('assertRegistered > given an unknown ISO-2 > then 400 and does not fold to TH', async () => {
    stored([...COMPILED_COUNTRIES]);
    await expect(service.assertRegistered('TW')).rejects.toThrow(
      'Unknown country TW. Create it in Markets first.',
    );
  });

  it('seedCompiledCountries > given empty rows > then bulkWrites setOnInsert for every ISO-3166 code', async () => {
    await service.seedCompiledCountries();
    expect(entryModel.bulkWrite).toHaveBeenCalledTimes(1);
    const ops = entryModel.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: {
        filter: { iso2: string };
        update: { $setOnInsert: Record<string, unknown> };
        upsert: boolean;
      };
    }>;
    expect(ops.length).toBeGreaterThanOrEqual(SEEDED_COUNTRIES.length);
    expect(ops.length).toBe(249);
    const th = ops.find((op) => op.updateOne.filter.iso2 === 'TH');
    expect(th?.updateOne).toEqual(
      expect.objectContaining({
        filter: { iso2: 'TH' },
        update: {
          $setOnInsert: expect.objectContaining({
            iso2: 'TH',
            updated_by: COUNTRY_SEED_ACTOR,
          }),
        },
        upsert: true,
      }),
    );
    const mm = ops.find((op) => op.updateOne.filter.iso2 === 'MM');
    expect(mm?.updateOne.update.$setOnInsert).toEqual(
      expect.objectContaining({
        iso2: 'MM',
        name: 'Myanmar',
        timezone: 'Asia/Yangon',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
      }),
    );
    const br = ops.find((op) => op.updateOne.filter.iso2 === 'BR');
    expect(br?.updateOne.update.$setOnInsert).toEqual(
      expect.objectContaining({
        iso2: 'BR',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
      }),
    );
  });
});

describe('CountriesService on its port (#6395 Part 3 review)', () => {
  it('create > given a create that wins the race past the read (the store answers duplicate) > then 409, no region write and no audit row', async () => {
    const registry = {
      listByIso2: jest.fn().mockResolvedValue([]),
      findByIso2: jest.fn().mockResolvedValue(null),
      insert: jest.fn().mockResolvedValue('duplicate'),
      insertMissing: jest.fn(),
      addCountryToRegion: jest.fn(),
    } satisfies Record<keyof CountriesPort, jest.Mock>;
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const service = new CountriesService(registry, activity as never);

    const created = service.create(
      {
        iso2: 'bn',
        name: 'Brunei',
        timezone: 'Asia/Brunei',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
      },
      ACTOR,
    );

    await expect(created).rejects.toBeInstanceOf(ConflictException);
    await expect(created).rejects.toThrow(COUNTRY_ALREADY_EXISTS_MESSAGE);
    expect(registry.findByIso2).toHaveBeenCalledWith('BN');
    expect(registry.insert).toHaveBeenCalledTimes(1);
    expect(registry.addCountryToRegion).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('create > given a new country > then the Southeast Asia region gets its code after the row is stored and before the audit row', async () => {
    const calls: string[] = [];
    const registry = {
      listByIso2: jest.fn().mockResolvedValue([]),
      findByIso2: jest.fn().mockResolvedValue(null),
      insert: jest.fn().mockImplementation(async () => {
        calls.push('insert');
        return 'inserted';
      }),
      insertMissing: jest.fn(),
      addCountryToRegion: jest.fn().mockImplementation(async () => {
        calls.push('region');
      }),
    } satisfies Record<keyof CountriesPort, jest.Mock>;
    const activity = {
      append: jest.fn().mockImplementation(async () => {
        calls.push('activity');
      }),
    };
    const service = new CountriesService(registry, activity as never);

    await service.create(
      {
        iso2: 'bn',
        name: 'Brunei',
        timezone: 'Asia/Brunei',
        locale_ids: ['en'],
        payout_rails: ['crypto'],
        fee_lane: 'USD',
      },
      ACTOR,
    );

    expect(registry.addCountryToRegion).toHaveBeenCalledTimes(1);
    expect(registry.addCountryToRegion).toHaveBeenCalledWith('sea', 'BN');
    expect(calls).toEqual(['insert', 'region', 'activity']);
  });

  it('create > given the region write fails > then the error reaches the caller and no audit row is written', async () => {
    const registry = {
      listByIso2: jest.fn().mockResolvedValue([]),
      findByIso2: jest.fn().mockResolvedValue(null),
      insert: jest.fn().mockResolvedValue('inserted'),
      insertMissing: jest.fn(),
      addCountryToRegion: jest.fn().mockRejectedValue(new Error('region down')),
    } satisfies Record<keyof CountriesPort, jest.Mock>;
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const service = new CountriesService(registry, activity as never);

    await expect(
      service.create(
        {
          iso2: 'bn',
          name: 'Brunei',
          timezone: 'Asia/Brunei',
          locale_ids: ['en'],
          payout_rails: ['crypto'],
          fee_lane: 'USD',
        },
        ACTOR,
      ),
    ).rejects.toThrow('region down');
    expect(activity.append).not.toHaveBeenCalled();
  });
});
