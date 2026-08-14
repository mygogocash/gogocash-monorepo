import 'reflect-metadata';

import { Test, TestingModule } from '@nestjs/testing';

import { AuthProviderAvailabilityController } from './auth-provider-availability.controller';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';

const GUARDS_METADATA = '__guards__';

describe('AuthProviderAvailabilityController', () => {
  let controller: AuthProviderAvailabilityController;
  let availabilityService: { getMatrix: jest.Mock };

  beforeEach(async () => {
    availabilityService = { getMatrix: jest.fn().mockResolvedValue({}) };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [AuthProviderAvailabilityController],
      providers: [
        {
          provide: AuthProviderAvailabilityService,
          useValue: availabilityService,
        },
      ],
    }).compile();

    controller = moduleRef.get(AuthProviderAvailabilityController);
  });

  it('read > given recorded rows > then answers with the matrix', async () => {
    availabilityService.getMatrix.mockResolvedValue({
      ios: { apple: true, google: true },
    });

    await expect(controller.read()).resolves.toEqual({
      ios: { apple: true, google: true },
    });
  });

  /**
   * The sign-in screen reads this BEFORE anyone can sign in, so a guard here
   * would be a deadlock, not a hardening. Deliberately unauthenticated: the
   * response says which login buttons to draw and carries nothing private.
   *
   * Would fail if someone reflexively added `AuthAdminGuard` or a Firebase
   * guard to this controller.
   */
  it('carries no guard, so a signed-out device can read it', () => {
    const classGuards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        AuthProviderAvailabilityController,
      ) as unknown[]) ?? [];
    const methodGuards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        AuthProviderAvailabilityController.prototype.read,
      ) as unknown[]) ?? [];

    expect([...classGuards, ...methodGuards]).toEqual([]);
  });
});
