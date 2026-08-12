import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { DEEPLINK_OWNER_OFFER_MERCHANT_INDEX } from '../deeplink-identity-index.migration';

export type DeeplinkDocument = HydratedDocument<Deeplink>;

/**
 * `source` for a row that records a CLICK we sent, not a link we minted.
 *
 * Involve Xtra "Shop Now" reuses a shared pre-minted tracking link and appends
 * `aff_sub` client-side, deliberately never calling `/deeplink/generate`
 * (#711 REQ-ATTR-1 — the 1,000-unique/30-day cap). That leaves no mint record,
 * and `ConversionIngestService.hasIssuedMint` treats a missing record as an
 * unattributable claim, so legitimate Xtra purchases were quarantined as
 * forgeries. `POST /involve/xtra-click` writes one of these rows instead.
 *
 * MUST NOT be `'involve'`. `InvolveService.findLegacyGeneralDestination` matches
 * on "no destination_hash AND (source 'involve' OR absent) AND empty
 * destination_url" — precisely the shape of these rows — and returns the hit as
 * the user's tracked link for the normal mint path. Sharing the source would
 * make a click record get served as a mint. Kept separate, these rows are
 * invisible to every existing reader except the attribution gate, which opts in
 * explicitly.
 */
export const XTRA_CLICK_SOURCE = 'involve_xtra_click';
@Schema({ timestamps: true, autoIndex: false })
export class Deeplink {
  @Prop({ type: Number, required: true })
  offer_id: number;
  @Prop({ type: Number, required: true })
  merchant_id: number;
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;
  @Prop({ type: String, required: true })
  deeplink: string;
  @Prop({ type: [Date], required: false })
  click_date: Date[];
  /**
   * Affiliate network that issued this tracking link. `'involve'` default keeps
   * every pre-existing deeplink valid without a backfill migration; new-network
   * deeplinks stamp their own source ('optimise' / 'accesstrade').
   */
  @Prop({ type: String, default: 'involve' })
  source: string;
  /** Canonical coupon/product target used when the provider link was minted. */
  @Prop({ type: String, required: false })
  destination_url?: string;
  /** SHA-256 of destination_url; optional only for pre-migration legacy rows. */
  @Prop({ type: String, required: false })
  destination_hash?: string;
}

export const DeeplinkSchema = SchemaFactory.createForClass(Deeplink);

/**
 * Declared for schema/tooling visibility but never auto-created. InvolveService
 * performs a duplicate preflight and creates it asynchronously; legacy
 * duplicates therefore cannot make application bootstrap fail.
 * The bounded key uses the destination hash to stay below Mongo's index-key
 * limit. The service also compares the persisted full canonical URL and fails
 * closed if a hash lookup ever returns a different destination.
 */
DeeplinkSchema.index(
  {
    source: 1,
    user_id: 1,
    offer_id: 1,
    merchant_id: 1,
    destination_hash: 1,
  },
  {
    name: 'affiliate_destination_identity_unique_v1',
    unique: true,
    partialFilterExpression: {
      destination_hash: { $type: 'string' },
      source: { $type: 'string' },
    },
  },
);

/**
 * Inert declaration for tooling and fresh databases. Production keeps
 * `autoIndex: false`; existing collections must use the audited #1466
 * migration so index build, readback, and rollback are controlled.
 */
DeeplinkSchema.index(DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.key, {
  name: DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name,
});
