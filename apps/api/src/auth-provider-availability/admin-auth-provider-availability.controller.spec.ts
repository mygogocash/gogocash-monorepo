import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
} from '../admin/admin-native-write-capability';
import { ROLES_KEY } from '../admin/roles.decorator';
import { AdminAuthProviderAvailabilityController } from './admin-auth-provider-availability.controller';
import { UpdateAuthProviderAvailabilityDto } from './dto/update-auth-provider-availability.dto';

const rolesOn = (method: string): string[] | undefined =>
  Reflect.getMetadata(
    ROLES_KEY,
    AdminAuthProviderAvailabilityController.prototype[
      method as keyof AdminAuthProviderAvailabilityController
    ] as object,
  );

const capabilityOn = (method: string): unknown =>
  Reflect.getMetadata(
    ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
    AdminAuthProviderAvailabilityController.prototype[
      method as keyof AdminAuthProviderAvailabilityController
    ] as object,
  );

describe('AdminAuthProviderAvailabilityController contract', () => {
  /**
   * Writing this matrix decides which login buttons a released binary shows.
   * A wrong value on iOS is an App Store Guideline 4.8 exposure on a LIVE
   * listing, so it sits at the same tier as the value-minting writes rather
   * than at an edit tier.
   */
  it('requires superadmin to change the matrix', () => {
    expect(rolesOn('update')).toContain('superadmin');
  });

  /** Reading the matrix reveals no secret, so it stays at the read tier. */
  it('allows the read-only viewer role to read the matrix', () => {
    expect(rolesOn('read')).toContain('viewer');
  });

  /**
   * Declaring names the route as a CANDIDATE for the native admin app. It is
   * inert until an approval is committed AND the environment allowlists it —
   * `ADMIN_NATIVE_WRITE_APPROVALS` is still empty, so a native session is
   * refused today. See admin-native-write-declarations.spec.ts.
   */
  it('declares the native write capability on the write', () => {
    expect(capabilityOn('update')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.AUTH_PROVIDER_AVAILABILITY_WRITE,
    );
  });

  it('leaves the read undeclared, so it never widens the native surface', () => {
    expect(capabilityOn('read')).toBeUndefined();
  });

  it('rejects a provider this build does not know', async () => {
    const dto = plainToInstance(UpdateAuthProviderAvailabilityDto, {
      ios: { wechat: true },
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects a platform this build does not know', async () => {
    const dto = plainToInstance(UpdateAuthProviderAvailabilityDto, {
      windows: { google: true },
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.map((error) => error.property)).toContain('windows');
  });

  /**
   * A string "false" is truthy in JavaScript. Coercing it would silently turn a
   * provider ON while the admin believed they had turned it off.
   */
  it('rejects a non-boolean enabled value rather than coercing it', async () => {
    const dto = plainToInstance(UpdateAuthProviderAvailabilityDto, {
      web: { google: 'false' },
    });

    const errors = await validate(dto, { whitelist: true });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('accepts a well-formed patch', async () => {
    const dto = plainToInstance(UpdateAuthProviderAvailabilityDto, {
      ios: { apple: true, google: true },
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
  });
});
