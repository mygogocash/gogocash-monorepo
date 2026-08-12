import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PdpaConsentDocument = HydratedDocument<PdpaConsent>;

// One consented purpose (e.g. CASHBACK_TRACKING, ANALYTICS_TRACKING) with the
// exact text shown to the user when they granted/denied it.
@Schema({ _id: false })
export class PdpaConsentPurpose {
  @Prop({ type: String, required: true })
  purposeCode: string;

  @Prop({ type: Boolean, required: true })
  granted: boolean;

  @Prop({ type: String, required: false })
  consentText?: string;
}
const PdpaConsentPurposeSchema =
  SchemaFactory.createForClass(PdpaConsentPurpose);

// prod-readiness F13: durable PDPA consent audit record. NOTE FOR LEGAL REVIEW:
// this is a sensible starting schema — confirm the required fields, whether an
// anonymous (pre-login) consentId is sufficient, and the retention period.
// Cookie/tracking consent is captured for anonymous visitors, so `consentId`
// (a stable per-install id supplied by the client) is the primary key; `userId`
// is linked only when a signed-in user accepts.
@Schema({ timestamps: true, collection: 'pdpa-consent' })
export class PdpaConsent {
  @Prop({ type: String, required: true, index: true })
  consentId: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: false, index: true })
  userId?: Types.ObjectId;

  @Prop({ type: String, required: true })
  method: string;

  @Prop({ type: [PdpaConsentPurposeSchema], required: true, default: [] })
  purposes: PdpaConsentPurpose[];

  @Prop({ type: String, required: false })
  locale?: string;
}

export const PdpaConsentSchema = SchemaFactory.createForClass(PdpaConsent);

PdpaConsentSchema.index({ consentId: 1, createdAt: -1 });

/**
 * #1465 account-link bridge: `findLinkedConsentIds` filters on
 * `{ userId, method: 'ACCOUNT_LINK' }` and sorts by `createdAt` descending, on
 * the money path. The single-field `userId` index alone would make that an
 * index scan of every row the account owns, an in-memory `method` filter, and a
 * blocking in-memory sort. Historical versions appended on every login, so old
 * accounts may still carry many duplicates even though current writes upsert.
 * This compound index turns the bridge into a bounded, ordered range read.
 */
PdpaConsentSchema.index({ userId: 1, method: 1, createdAt: -1 });
