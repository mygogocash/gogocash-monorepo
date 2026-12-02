import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';

import { MISSING_ORDERS_PORT_PROVIDER } from 'src/admin/missing-orders/missing-orders.mongo.adapter';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { SupportInboxModule } from 'src/support-inbox/support-inbox.module';
import { WithdrawModule } from 'src/withdraw/withdraw.module';

import {
  SupportAiDraft,
  SupportAiDraftSchema,
} from './schemas/support-ai-draft.schema';
import {
  SupportAiSpend,
  SupportAiSpendSchema,
} from './schemas/support-ai-spend.schema';
import { AdminSupportAiController } from './admin-support-ai.controller';
import { SupportAiDraftService } from './support-ai-draft.service';
import { SupportAiLookupsService } from './support-ai-lookups.service';
import { SUPPORT_AI_STORE_PORT_PROVIDER } from './support-ai-store.mongo.adapter';

/**
 * Stage 3 inbox AI: drafts for staff, off by default
 * (`SUPPORT_AI_DRAFTS_ENABLED=1`, `SUPPORT_AI_KNOWLEDGE_DIR`, and a model
 * provider's credential: see `support-ai-provider.ts`). Reads member
 * data only; writes only its own drafts and spend; never sends. Its routes
 * (`AdminSupportAiController`) sit under the Customer Inbox's path.
 *
 * It imports SupportInboxModule to read chats. The reverse import would be
 * a cycle (WithdrawModule reaches SupportInboxModule through UserModule), so
 * the inbox never imports this module.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    // Custom roles' `inbox:view` / `inbox:manage` for RolesGuard.
    AdminRoleModule,
    AdminActivityModule,
    AdminScopeModule,
    SupportInboxModule,
    WithdrawModule,
    // The missing-orders port reads claims; it needs these two models.
    MongooseModule.forFeature([
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Offer.name, schema: OfferSchema },
      // The AI's own store: its drafts and its monthly spend.
      { name: SupportAiDraft.name, schema: SupportAiDraftSchema },
      { name: SupportAiSpend.name, schema: SupportAiSpendSchema },
    ]),
  ],
  controllers: [AdminSupportAiController],
  providers: [
    MISSING_ORDERS_PORT_PROVIDER,
    SupportAiLookupsService,
    SupportAiDraftService,
    SUPPORT_AI_STORE_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
  ],
  exports: [SupportAiDraftService],
})
export class SupportAiModule {}
