import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
} from '../admin/admin-native-write-capability';
import { ROLES_KEY } from '../admin/roles.decorator';
import { AdminAppChromeController } from './admin-app-chrome.controller';
import { UpdateAppChromeDto } from './dto/update-app-chrome.dto';

const rolesOn = (method: string): string[] | undefined =>
  Reflect.getMetadata(
    ROLES_KEY,
    AdminAppChromeController.prototype[
      method as keyof AdminAppChromeController
    ] as object,
  );

const capabilityOn = (method: string): unknown =>
  Reflect.getMetadata(
    ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
    AdminAppChromeController.prototype[
      method as keyof AdminAppChromeController
    ] as object,
  );

describe('AdminAppChromeController contract', () => {
  it('requires superadmin to change the chrome', () => {
    expect(rolesOn('update')).toContain('superadmin');
  });

  it('allows the read-only viewer role to read the chrome', () => {
    expect(rolesOn('read')).toContain('viewer');
  });

  it('declares the native write capability on the write', () => {
    expect(capabilityOn('update')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.APP_CHROME_WRITE,
    );
  });

  it('leaves the read undeclared, so it never widens the native surface', () => {
    expect(capabilityOn('read')).toBeUndefined();
  });

  it('rejects a destination this build does not know', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      bottom_nav_4: 'gogopass',
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('bottom_nav_4');
  });

  it('rejects a market that is not ISO-2', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'SGP',
      bottom_nav_4: 'favorites',
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('market');
  });

  it('rejects an unknown field rather than silently dropping a locked slot', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'VN',
      bottom_nav_4: 'favorites',
      home: 'hidden',
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('home');
  });

  it('accepts a well-formed patch', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      bottom_nav_4: 'favorites',
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });

  it('accepts a density-only patch', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      mobile_density: 3,
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });

  it('accepts a string "3" density and rejects null', async () => {
    const asString = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      mobile_density: '3',
    });
    await expect(
      validate(asString, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);

    const asNull = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      mobile_density: null,
    });
    const errors = await validate(asNull, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.map((error) => error.property)).toContain('mobile_density');
  });

  it('rejects a density this build does not know', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      mobile_density: 4,
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('mobile_density');
  });

  it('accepts a features-only patch', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      features: { golink: 'live', quest: 'live' },
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });

  it('accepts a GoGoPass overlay', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'VN',
      features: { gogopass: 'hidden' },
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });

  it('rejects an unknown GoGoPass state', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'VN',
      features: { gogopass: 'coming_soon' },
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects an unknown GoGoLink state', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'PH',
      features: { golink: 'beta' },
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('accepts a Welcome 2.0 switch and a shell choice', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'TH',
      features: { welcome_v2: 'live' },
      feature_badges: { welcome_v2: 'none' },
      customer_shell: 'v2',
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });

  it('rejects a Welcome 2.0 state that is not On/Off', async () => {
    const dto = plainToInstance(UpdateAppChromeDto, {
      market: 'TH',
      features: { welcome_v2: 'coming_soon' },
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('features');
  });

  it('rejects a shell this build does not know', async () => {
    for (const customer_shell of ['v3', 'live', 'V2']) {
      const dto = plainToInstance(UpdateAppChromeDto, {
        market: 'TH',
        customer_shell,
      });

      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      expect(errors.map((error) => error.property)).toContain('customer_shell');
    }
  });
});
