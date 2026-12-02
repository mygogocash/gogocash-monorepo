import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { MISSING_ORDERS_PORT_PROVIDER } from 'src/admin/missing-orders/missing-orders.mongo.adapter';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { WithdrawModule } from 'src/withdraw/withdraw.module';

import {
  SupportAiDraft,
  SupportAiDraftSchema,
} from './schemas/support-ai-draft.schema';
import {
  SupportAiSpend,
  SupportAiSpendSchema,
} from './schemas/support-ai-spend.schema';
import { SupportAiDraftService } from './support-ai-draft.service';
import { SupportAiLookupsService } from './support-ai-lookups.service';
import { SUPPORT_AI_STORE_PORT_PROVIDER } from './support-ai-store.mongo.adapter';

/**
 * Stage 3 inbox AI: drafts for staff, off by default
 * (`SUPPORT_AI_DRAFTS_ENABLED=1`, `SUPPORT_AI_KNOWLEDGE_DIR`, and a model
 * provider's credential: see `support-ai-provider.ts`). Reads member
 * data only; writes only its own drafts and spend; no route, no send.
 */
@Module({
  imports: [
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
  providers: [
    MISSING_ORDERS_PORT_PROVIDER,
    SupportAiLookupsService,
    SupportAiDraftService,
    SUPPORT_AI_STORE_PORT_PROVIDER,
  ],
  exports: [SupportAiDraftService],
})
export class SupportAiModule {}
