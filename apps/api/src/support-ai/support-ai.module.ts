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
  CLOSED_SUPPORT_AI_BUDGET,
  SUPPORT_AI_BUDGET,
  SupportAiDraftService,
} from './support-ai-draft.service';
import { SupportAiLookupsService } from './support-ai-lookups.service';

/**
 * Stage 3 inbox AI: drafts for staff, off by default
 * (`SUPPORT_AI_DRAFTS_ENABLED=1`, plus `ANTHROPIC_API_KEY` and
 * `SUPPORT_AI_KNOWLEDGE_DIR`). Read-only: no route, no write, no send.
 */
@Module({
  imports: [
    WithdrawModule,
    // The missing-orders port reads claims; it needs these two models.
    MongooseModule.forFeature([
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [
    MISSING_ORDERS_PORT_PROVIDER,
    SupportAiLookupsService,
    SupportAiDraftService,
    // Closed until the monthly spend store lands.
    { provide: SUPPORT_AI_BUDGET, useValue: CLOSED_SUPPORT_AI_BUDGET },
  ],
  exports: [SupportAiDraftService],
})
export class SupportAiModule {}
