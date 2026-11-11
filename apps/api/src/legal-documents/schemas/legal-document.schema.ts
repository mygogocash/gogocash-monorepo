import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import {
  LEGAL_DOCUMENT_TYPES,
  LegalDocumentType,
} from '../legal-document.contract';

export type LegalDocumentDocument = HydratedDocument<LegalDocument>;

@Schema({ collection: 'legal_documents', timestamps: true })
export class LegalDocument {
  @Prop({ required: true, trim: true })
  slug!: string;

  @Prop({ type: String, required: true, enum: LEGAL_DOCUMENT_TYPES })
  type!: LegalDocumentType;

  /** Unique only for the singleton Terms and Privacy document types. */
  @Prop({ type: String, required: false })
  singleton_key?: 'terms_of_service' | 'privacy_notice';

  /**
   * Launch market this variant serves (#1907), uppercase ISO-2, derived from
   * the `<slug>-<market>` suffix at creation. ABSENT means the base document
   * — the one every market falls back to when it has no variant of its own.
   */
  @Prop({ type: String, required: false })
  market?: string;

  @Prop({ required: true, default: 0, min: 0 })
  revision!: number;

  @Prop({ type: Date, required: false, default: null })
  archived_at?: Date | null;

  @Prop({ type: String, required: false })
  archived_by?: string;
}

export const LegalDocumentSchema = SchemaFactory.createForClass(LegalDocument);
LegalDocumentSchema.index(
  { slug: 1 },
  { unique: true, name: 'uniq_legal_document_slug' },
);
/**
 * One Terms and one Privacy document per market (#1907). Base rows have no
 * `market` and index as null, so there is still exactly one base document of
 * each singleton type; a `<slug>-<market>` variant occupies its own slot.
 *
 * A partial filter rather than `sparse`: a compound sparse index skips a row
 * only when EVERY key is missing, so a `general` document carrying a market
 * would still be indexed and capped at one per market. Production migration:
 * `scripts/migrate-legal-document-singleton-market-index.ts` adds this index
 * and then drops the legacy (singleton_key) one; until it runs, creating the
 * first market variant fails with E11000 (fail-closed, base rows untouched).
 */
LegalDocumentSchema.index(
  { singleton_key: 1, market: 1 },
  {
    unique: true,
    partialFilterExpression: {
      singleton_key: { $exists: true },
    },
    name: 'uniq_legal_document_singleton_market',
  },
);
