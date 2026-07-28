import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { PartnerAdminController } from './partner.admin.controller';
import { PartnerCredentialGuard } from './partner-credential.guard';
import { PartnerCredentialService } from './partner-credential.service';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerApp, PartnerAppSchema } from './schemas/partner-app.schema';
import {
  PartnerCredential,
  PartnerCredentialSchema,
} from './schemas/partner-credential.schema';

/**
 * Partner registry + credentials.
 *
 * Exports `PartnerRegistryService`, `PartnerCredentialService`, and
 * `PartnerCredentialGuard` so Phase 4+ modules (ingest, quest wiring) can
 * mount the guard on the ingest controller without re-wiring the model
 * providers or duplicating the guard.
 *
 * `JwtService` is provided here so `AuthAdminGuard`, applied at the admin
 * controller level, can construct successfully — same pattern brand/offer
 * modules use to reuse the admin auth guard outside `AdminModule`.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PartnerApp.name, schema: PartnerAppSchema },
      { name: PartnerCredential.name, schema: PartnerCredentialSchema },
    ]),
  ],
  controllers: [PartnerAdminController],
  providers: [
    PartnerRegistryService,
    PartnerCredentialService,
    PartnerCredentialGuard,
    JwtService,
  ],
  exports: [
    PartnerRegistryService,
    PartnerCredentialService,
    PartnerCredentialGuard,
  ],
})
export class PartnerModule {}
