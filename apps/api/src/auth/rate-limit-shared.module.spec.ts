import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { AppModule } from 'src/app.module';

import { RateLimitSharedModule } from './rate-limit-shared.module';

/**
 * Kept out of `rate-limit.store.spec.ts`: importing `src/app.module` under
 * Jest ESM duplicates `rate-limit.store` (path alias vs relative), so the
 * process-wide shared-store pins in that file would no longer share one
 * `processStore` with `RateLimitGuard`.
 */
describe('RateLimitSharedModule registration', () => {
  it('is registered on the root AppModule', () => {
    const imports =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) ?? [];
    expect(imports).toEqual(expect.arrayContaining([RateLimitSharedModule]));
  });
});
