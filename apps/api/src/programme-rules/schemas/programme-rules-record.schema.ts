import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  PARTNER_TERMS_TEXT_MAX,
  PROMOTION_METHOD_KEYS,
  type CashbackRule,
  type PromotionMethod,
} from '../programme-rules.terms';

/**
 * #3130 slice D: dated, append-only promotion-rules records per partner
 * programme. A change appends a new record with the next `sequence`; no
 * record is ever updated or deleted, so the history of a programme's rules
 * is the collection itself.
 *
 * Two kinds share one sequence space per programme and kind:
 *  - `operator`: an admin recorded the rules from the partner's terms, with
 *    the date they checked and a link to the terms. The go-live gate reads
 *    the latest one.
 *  - `partner_terms`: the partner sync saw the programme's terms text change
 *    (the first one is the baseline). Kept with its hash and a bounded copy of
 *    the text so an operator can see what changed.
 *
 * `autoIndex: false`, the repo rule. `npm run migrate:programme-rules-indexes`
 * creates the unique `(source, programme_id, kind, sequence)` index that makes
 * two concurrent appends of the same change collide instead of both landing.
 */
export const PROGRAMME_RULES_COLLECTION = 'programme_rules';
export const PROGRAMME_RULES_SEQUENCE_INDEX =
  'programme_rules_sequence_unique_v1';

export const PROGRAMME_RULES_KINDS = ['operator', 'partner_terms'] as const;
export type ProgrammeRulesKind = (typeof PROGRAMME_RULES_KINDS)[number];

export type ProgrammeRulesRecordDocument =
  HydratedDocument<ProgrammeRulesRecord>;

@Schema({
  collection: PROGRAMME_RULES_COLLECTION,
  timestamps: false,
  versionKey: false,
  autoIndex: false,
})
export class ProgrammeRulesRecord {
  /** Partner network, e.g. `involve`. */
  @Prop({ required: true, type: String, trim: true, lowercase: true })
  source!: string;

  /** The partner's id for the programme (Involve `offer_id`), as a string. */
  @Prop({ required: true, type: String, trim: true, maxlength: 80 })
  programme_id!: string;

  @Prop({ required: true, type: String, enum: PROGRAMME_RULES_KINDS })
  kind!: ProgrammeRulesKind;

  /** 1, 2, 3 ... per programme and kind. */
  @Prop({ required: true, type: Number, min: 1 })
  sequence!: number;

  @Prop({ type: [String], enum: PROMOTION_METHOD_KEYS, default: [] })
  allowed_methods!: PromotionMethod[];

  @Prop({ type: [String], enum: PROMOTION_METHOD_KEYS, default: [] })
  prohibited_methods!: PromotionMethod[];

  @Prop({
    required: true,
    type: String,
    enum: ['allowed', 'prohibited', 'unknown'],
  })
  cashback!: CashbackRule;

  /** When this record was appended: the date the sync saw the text, or saved. */
  @Prop({ required: true, type: Date })
  recorded_at!: Date;

  /** Partner's name for the programme, for alerts and history. */
  @Prop({ type: String, trim: true, maxlength: 300, default: null })
  programme_name?: string | null;

  // --- partner_terms ---

  /** SHA-256 of the normalised terms text (`partnerTermsHash`). */
  @Prop({ type: String, default: null })
  terms_hash?: string | null;

  @Prop({ type: String, maxlength: PARTNER_TERMS_TEXT_MAX, default: null })
  terms_text?: string | null;

  @Prop({ type: String, enum: ['parsed', 'unparsed'], default: null })
  parse_status?: 'parsed' | 'unparsed' | null;

  // --- operator ---

  /** The offer row the operator recorded the rules on. */
  @Prop({ type: MongooseSchema.Types.ObjectId, default: null })
  offer_ref?: Types.ObjectId | null;

  /** Link to the partner's terms the operator read. */
  @Prop({ type: String, trim: true, maxlength: 500, default: null })
  source_url?: string | null;

  /** The day the operator checked the partner's terms. */
  @Prop({ type: Date, default: null })
  checked_on?: Date | null;

  @Prop({ type: String, trim: true, maxlength: 500, default: null })
  note?: string | null;

  @Prop({ type: String, default: null })
  recorded_by_id?: string | null;

  @Prop({ type: String, default: null })
  recorded_by_label?: string | null;

  /** Hash of the partner terms the operator read, when there were any. */
  @Prop({ type: String, default: null })
  against_terms_hash?: string | null;

  /** The operator recorded Allowed while the partner text read Prohibited. */
  @Prop({ type: Boolean, default: false })
  contradicts_partner_terms?: boolean;
}

export const ProgrammeRulesRecordSchema =
  SchemaFactory.createForClass(ProgrammeRulesRecord);

ProgrammeRulesRecordSchema.index(
  { source: 1, programme_id: 1, kind: 1, sequence: -1 },
  { name: PROGRAMME_RULES_SEQUENCE_INDEX, unique: true },
);
