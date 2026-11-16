import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AuthModule } from 'src/auth/auth.module';
import { UserModule } from 'src/user/user.module';
import { PARTNER_REATTRIBUTOR } from 'src/user/partner-reattributor.port';

import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';

import { CELO_ACTION_VERIFIER } from './chain/celo-action-verifier';
import { EvmChainReceiptVerifier } from './chain/evm-chain-receipt-verifier';
import { PartnerAdminController } from './partner.admin.controller';
import { PARTNER_APP_PORT_PROVIDER } from './partner-app.mongo.adapter';
import { PARTNER_CHAIN_CLAIM_PORT_PROVIDER } from './partner-chain-claim.mongo.adapter';
import { PARTNER_CIRCUIT_BREAKER_EVENT_PORT_PROVIDER } from './partner-circuit-breaker-event.mongo.adapter';
import { PARTNER_CREDENTIAL_PORT_PROVIDER } from './partner-credential.mongo.adapter';
import { PARTNER_EVENT_RECEIPT_PORT_PROVIDER } from './partner-event-receipt.mongo.adapter';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialGuard } from './partner-credential.guard';
import { PartnerCredentialService } from './partner-credential.service';
import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerIngestController } from './partner-ingest.controller';
import { PartnerIngestService } from './partner-ingest.service';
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
    AuthModule,
    AdminRoleModule,
    AdminScopeModule,
    UserModule,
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
      // #1060 Phase 8 — accepted LIVE partner events emit a QuestOutbox row
      // so the quest-task engine can process them idempotently. Declaring
      // the model here (rather than importing QuestTaskEngineModule) keeps
      // the dependency graph shallow and avoids a partner→quest→partner
      // cycle if quest wiring ever imports partner services back.
      {
        name: QuestOutbox.name,
        schema: QuestOutboxSchema,
      },
    ]),
  ],
  controllers: [PartnerAdminController, PartnerIngestController],
  providers: [
    PARTNER_APP_PORT_PROVIDER,
    PARTNER_CREDENTIAL_PORT_PROVIDER,
    PARTNER_CIRCUIT_BREAKER_EVENT_PORT_PROVIDER,
    PARTNER_EVENT_RECEIPT_PORT_PROVIDER,
    PARTNER_CHAIN_CLAIM_PORT_PROVIDER,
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
