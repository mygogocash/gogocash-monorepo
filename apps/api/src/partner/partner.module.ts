import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AuthModule } from 'src/auth/auth.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { UserModule } from 'src/user/user.module';
import { PARTNER_REATTRIBUTOR } from 'src/user/partner-reattributor.port';
import { QuestOutboxDataModule } from 'src/quest-task-engine/quest-outbox-data.module';

import { CELO_ACTION_VERIFIER } from './chain/celo-action-verifier';
import { EvmChainReceiptVerifier } from './chain/evm-chain-receipt-verifier';
import { PartnerAdminController } from './partner.admin.controller';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialGuard } from './partner-credential.guard';
import { PartnerCredentialService } from './partner-credential.service';
import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerIngestController } from './partner-ingest.controller';
import { PartnerIngestService } from './partner-ingest.service';
import { MongoPartnerAdapter } from './partner.mongo.adapter';
import { PartnerPort } from './partner.port';
import { PostgresPartnerAdapter } from './partner.postgres.adapter';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerApp, PartnerAppSchema } from './schemas/partner-app.schema';
import {
  PartnerChainClaim,
  PartnerChainClaimSchema,
} from './schemas/partner-chain-claim.schema';
import {
  PartnerCircuitBreakerEvent,
  PartnerCircuitBreakerEventSchema,
} from './schemas/partner-circuit-breaker-event.schema';
import {
  PartnerCredential,
  PartnerCredentialSchema,
} from './schemas/partner-credential.schema';
import {
  PartnerEventReceipt,
  PartnerEventReceiptSchema,
} from './schemas/partner-event-receipt.schema';

/**
 * Partner registry + credentials + circuit breakers + ingest.
 *
 * Exports `PartnerRegistryService`, `PartnerCredentialService`,
 * `PartnerCredentialGuard`, `PartnerCircuitBreakerService`, and
 * `PartnerIdentityReattributionService` so Phase 8 modules (quest wiring)
 * can consult the breaker before writing to the ledger and read the
 * partner registry — without re-wiring the model providers.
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
 *
 * `AuthModule` is imported so `RateLimitGuard` (mounted on the ingest
 * controller) can be resolved without re-declaring it here — the same
 * guard instance protects auth and partner traffic, sharing its in-memory
 * bucket map.
 *
 * `UserModule` is imported so `UserIdentityService` can be used by
 * `PartnerIngestService` to resolve `(provider, external_user_id)` pairs
 * to GoGoCash user_ids. The cycle in the other direction (User → Partner)
 * is broken by the `PARTNER_REATTRIBUTOR` port in `user/`: the port symbol
 * is owned by user code, and PartnerModule plugs in
 * `PartnerIdentityReattributionService` as the concrete implementation
 * under that symbol here.
 */
@Module({
  imports: [
    DataAccessModule,
    AuthModule,
    AdminRoleModule,
    AdminScopeModule,
    UserModule,
    QuestOutboxDataModule,
    MongooseModule.forFeature([
      { name: PartnerApp.name, schema: PartnerAppSchema },
      { name: PartnerCredential.name, schema: PartnerCredentialSchema },
      {
        name: PartnerCircuitBreakerEvent.name,
        schema: PartnerCircuitBreakerEventSchema,
      },
      {
        name: PartnerEventReceipt.name,
        schema: PartnerEventReceiptSchema,
      },
      {
        name: PartnerChainClaim.name,
        schema: PartnerChainClaimSchema,
      },
    ]),
  ],
  controllers: [PartnerAdminController, PartnerIngestController],
  providers: [
    ...createStorePortProvider(
      PartnerPort,
      MongoPartnerAdapter,
      (pool) => new PostgresPartnerAdapter(pool),
    ),
    PartnerRegistryService,
    PartnerCredentialService,
    PartnerCredentialGuard,
    PartnerCircuitBreakerService,
    PartnerIngestService,
    PartnerIdentityReattributionService,
    EvmChainReceiptVerifier,
    // Bind the concrete verifier to the CELO_ACTION_VERIFIER symbol so
    // PartnerIngestService's `@Optional() @Inject(CELO_ACTION_VERIFIER)`
    // picks it up automatically. Phase 6 shipped with the port empty; Phase
    // 7 (this file) plugs the concrete implementation in.
    {
      provide: CELO_ACTION_VERIFIER,
      useExisting: EvmChainReceiptVerifier,
    },
    // Bind the concrete reattributor to the port owned by user/ so
    // UserIdentityService.link() picks it up via `@Optional() @Inject()`
    // without user/ importing anything from partner/.
    {
      provide: PARTNER_REATTRIBUTOR,
      useExisting: PartnerIdentityReattributionService,
    },
    JwtService,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [
    PartnerRegistryService,
    PartnerCredentialService,
    PartnerCredentialGuard,
    PartnerCircuitBreakerService,
    PartnerIdentityReattributionService,
  ],
})
export class PartnerModule {}
