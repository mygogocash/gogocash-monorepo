import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { ACCOUNT_LINK_METHOD } from '../account-link-identity';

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

/**
 * Durable PDPA consent audit record (PDPA B.E. 2562 s.24(6), s.39; Privacy Notice row 12).
 * - Cookie/tracking consent is captured for anonymous visitors, so `consentId`
 *   (a stable per-install id supplied by the client) is the primary key.
 * - `userId` is linked via ACCOUNT_LINK bridge rows when an authenticated user
 *   signs in, enabling server-side purpose checks (#1465).
 * - On account deletion (#2292), ACCOUNT_LINK bridge rows are detached so that
 *   erased members cannot be tracked across device installs, while the underlying
 *   consent audit records remain immutable for the 5-year statutory retention period.
 */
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

  /**
   * #2230 — the client's notice version in force when the person decided
   * (`CONSENT_POLICY_VERSION` in apps/app/src/pdpa/cookieConsentStorage.ts).
   * `consentText` preserves the wording shown; this identifies WHICH policy it
   * was. Optional because legacy rows are version-unknown — a backfill or a
   * default would fabricate evidence, so absence is the honest value.
   */
  @Prop({ type: Number, required: false })
  policyVersion?: number;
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

/**
 * #2230 — append-only by guarantee, not by one service's discipline. Consent
 * rows are evidence (Notice row 12 promises a 5-year record of consent given
 * and withdrawn); `TermsDecisionSchema` already made the same call for terms
 * decisions. `recordConsent` only inserts and withdrawal is a new row, but a
 * future script or well-meaning migration must meet an error here, not
 * silence.
 *
 * One shape is allowed through: the #1465 account-link bridge
 * (`linkConsentToUser`) inserts identity rows via a `$setOnInsert`-only
 * upsert. That operation can only INSERT or no-op — `$setOnInsert` never
 * touches an existing document — so permitting exactly it preserves the
 * append-only property. Anything else, including a `$set` hidden beside a
 * `$setOnInsert`, is rejected.
 */
function rejectConsentMutation(): never {
  throw new Error('PDPA consent records are immutable.');
}

PdpaConsentSchema.pre('updateOne', rejectConsentMutation);
PdpaConsentSchema.pre('updateMany', rejectConsentMutation);
PdpaConsentSchema.pre('replaceOne', rejectConsentMutation);
PdpaConsentSchema.pre('findOneAndReplace', rejectConsentMutation);
PdpaConsentSchema.pre('deleteOne', rejectConsentMutation);
PdpaConsentSchema.pre('deleteMany', function () {
  const filter = this.getFilter();
  const options = this.getOptions() as
    { allowAccountLinkPurge?: boolean } | undefined;
  // #2292 — on account erasure (PDPA s.33), the ACCOUNT_LINK bridge mapping
  // tying the erased userId to physical client install IDs (consentId) is detached
  // to prevent persistent re-identification, while immutable consent evidence
  // is preserved for statutory accountability (s.24(6), s.39).
  if (
    options?.allowAccountLinkPurge === true &&
    filter?.method === ACCOUNT_LINK_METHOD &&
    filter?.userId
  ) {
    return;
  }
  rejectConsentMutation();
});
PdpaConsentSchema.pre(
  'deleteOne',
  { document: true, query: false },
  rejectConsentMutation,
);
PdpaConsentSchema.pre('findOneAndUpdate', function () {
  const update = this.getUpdate();
  const record =
    update && typeof update === 'object' && !Array.isArray(update)
      ? (update as Record<string, unknown>)
      : null;
  const operators = record ? Object.keys(record) : [];
  // The schema's `timestamps: true` plugin runs its own pre-hook first and
  // injects `$set: { updatedAt }` / `$setOnInsert: { createdAt }` into every
  // update. A `$set` carrying ONLY those bookkeeping keys is the plugin, not a
  // caller mutation; any other `$set` key is.
  const isPluginTimestampSet = (key: string): boolean => {
    if (key !== '$set') return false;
    const set = record?.[key];
    if (!set || typeof set !== 'object') return false;
    const keys = Object.keys(set as Record<string, unknown>);
    return (
      keys.length > 0 &&
      keys.every((field) => field === 'updatedAt' || field === 'createdAt')
    );
  };
  const insertOnly =
    operators.length > 0 &&
    operators.every(
      (key) => key === '$setOnInsert' || isPluginTimestampSet(key),
    ) &&
    operators.includes('$setOnInsert');
  if (!(this.getOptions().upsert === true && insertOnly)) {
    rejectConsentMutation();
  }
});
