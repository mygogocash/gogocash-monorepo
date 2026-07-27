import { MODULE_METADATA } from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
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
});
