import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { COMPILED_DEFAULT_HOME_LAYOUT } from '@gogocash/contracts';

import { ROLES_KEY } from '../admin/roles.decorator';
import { AdminHomeLayoutController } from './admin-home-layout.controller';
import { ReplaceHomeLayoutDto } from './dto/replace-home-layout.dto';

const rolesOn = (method: string): string[] | undefined =>
  Reflect.getMetadata(
    ROLES_KEY,
    AdminHomeLayoutController.prototype[
      method as keyof AdminHomeLayoutController
    ] as object,
  );

describe('AdminHomeLayoutController contract', () => {
  it('requires superadmin to replace the layout', () => {
    expect(rolesOn('replace')).toContain('superadmin');
  });

  it('allows the read-only viewer role to read the layout', () => {
    expect(rolesOn('read')).toContain('viewer');
  });

  it('rejects a module this build does not know', async () => {
    const dto = plainToInstance(ReplaceHomeLayoutDto, {
      market: 'VN',
      modules: [
        ...COMPILED_DEFAULT_HOME_LAYOUT.slice(0, 4),
        { id: 'made_up_rail', state: 'live' },
      ],
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects a market that is not ISO-2', async () => {
    const dto = plainToInstance(ReplaceHomeLayoutDto, {
      market: 'SGP',
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('market');
  });

  it('rejects an unknown field rather than silently dropping a locked slot', async () => {
    const dto = plainToInstance(ReplaceHomeLayoutDto, {
      market: 'VN',
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
      theme: 'dark',
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('theme');
  });

  it('accepts a well-formed replace-set', async () => {
    const dto = plainToInstance(ReplaceHomeLayoutDto, {
      market: 'PH',
      modules: [...COMPILED_DEFAULT_HOME_LAYOUT],
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });
});
