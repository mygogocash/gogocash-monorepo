import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ROLES_KEY } from '../admin/roles.decorator';
import { AdminCountriesController } from './admin-countries.controller';
import { CreateCountryDto } from './dto/create-country.dto';

const rolesOn = (method: string): string[] | undefined =>
  Reflect.getMetadata(
    ROLES_KEY,
    AdminCountriesController.prototype[
      method as keyof AdminCountriesController
    ] as object,
  );

describe('AdminCountriesController contract', () => {
  it('requires superadmin to create a country', () => {
    expect(rolesOn('create')).toContain('superadmin');
  });

  it('allows the read-only viewer role to list countries', () => {
    expect(rolesOn('list')).toContain('viewer');
  });

  it('rejects GCash as a payout rail', async () => {
    const dto = plainToInstance(CreateCountryDto, {
      iso2: 'ID',
      name: 'Indonesia',
      timezone: 'Asia/Jakarta',
      locale_ids: ['en'],
      payout_rails: ['gcash'],
      fee_lane: 'USD',
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.map((error) => error.property)).toContain('payout_rails');
  });

  it('rejects a locale this binary does not know', async () => {
    const dto = plainToInstance(CreateCountryDto, {
      iso2: 'ID',
      name: 'Indonesia',
      timezone: 'Asia/Jakarta',
      locale_ids: ['zh'],
      payout_rails: ['crypto'],
      fee_lane: 'USD',
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.map((error) => error.property)).toContain('locale_ids');
  });

  it('accepts an identity pack this binary knows but has not catalogued', async () => {
    const dto = plainToInstance(CreateCountryDto, {
      iso2: 'ID',
      name: 'Indonesia',
      timezone: 'Asia/Jakarta',
      locale_ids: ['id'],
      payout_rails: ['crypto'],
      fee_lane: 'USD',
    });
    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });

  it('accepts a well-formed create', async () => {
    const dto = plainToInstance(CreateCountryDto, {
      iso2: 'ID',
      name: 'Indonesia',
      timezone: 'Asia/Jakarta',
      locale_ids: ['en'],
      payout_rails: ['crypto'],
      fee_lane: 'USD',
    });
    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });
});
