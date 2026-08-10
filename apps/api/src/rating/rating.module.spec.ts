import { MODULE_METADATA } from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';

import { RatingModule } from './rating.module';

describe('RatingModule auth wiring', () => {
  it('owns the Firebase guard and imports the customer JWT module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      RatingModule,
    ) as unknown[];
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      RatingModule,
    ) as Array<{ module?: unknown }>;

    expect(providers).toContain(FirebaseAuthGuard);
    expect(imports.some((entry) => entry?.module === JwtModule)).toBe(true);
  });

  it('registers the membership model required by the customer rating benefit', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      RatingModule,
    ) as Array<{
      providers?: Array<{ provide?: unknown }>;
    }>;

    expect(
      imports.some((entry) =>
        entry.providers?.some(
          (provider) => provider.provide === getModelToken(Membership.name),
        ),
      ),
    ).toBe(true);
  });
});
