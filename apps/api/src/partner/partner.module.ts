import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { PartnerAdminController } from './partner.admin.controller';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialGuard } from './partner-credential.guard';
import { PartnerCredentialService } from './partner-credential.service';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerApp, PartnerAppSchema } from './schemas/partner-app.schema';
import {
  PartnerCircuitBreakerEvent,
  PartnerCircuitBreakerEventSchema,
} from './schemas/partner-circuit-breaker-event.schema';
import {
  PartnerCredential,
  PartnerCredentialSchema,
} from './schemas/partner-credential.schema';

/**
 * Partner registry + credentials + circuit breakers.
 *
 * Exports `PartnerRegistryService`, `PartnerCredentialService`,
 * `PartnerCredentialGuard`, and `PartnerCircuitBreakerService` so
 * Phase 4+ modules (ingest, quest wiring) can mount the guard on the
 * ingest controller AND consult the breaker before writing to the
 * ledger — without re-wiring the model providers or duplicating the
 * guard.
 *
 * The breaker service ships ahead of Phase 6 (ingest) on purpose: it
 * lets an operator kill-switch a partner today via the exact-string
 * `PARTNER_<KEY>_ENABLED=false` env var (see `partner-kill-switch.ts`),
 * and gives Phase 6 an unchanged public surface to wire against when it
 * lands.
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
      {
        name: PartnerCircuitBreakerEvent.name,
        schema: PartnerCircuitBreakerEventSchema,
      },
    ]),
  ],
  controllers: [PartnerAdminController],
  providers: [
    PartnerRegistryService,
    PartnerCredentialService,
    PartnerCredentialGuard,
    PartnerCircuitBreakerService,
    JwtService,
  ],
  exports: [
    PartnerRegistryService,
    PartnerCredentialService,
    PartnerCredentialGuard,
    PartnerCircuitBreakerService,
  ],
})
export class PartnerModule {}
