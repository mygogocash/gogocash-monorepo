import type { AdminCountrySet } from 'src/admin/scope/admin-geo-scope';

import type {
  ProgrammeRulesOfferRow,
  ProgrammeRulesRow,
} from './programme-rules.report';
import type { ProgrammeRulesKind } from './schemas/programme-rules-record.schema';

/**
 * The programme-rules port of the data-access layer (Neon move, #6396
 * Part 3, and the two remaining Offer reads). `ProgrammeRulesService`
 * reads and appends `programme_rules`, and reads Offer rows for the
 * report and the go-live gates, only through it.
 *
 * Records are append-only. Nothing here updates or deletes one. No method
 * runs in a transaction.
 *
 * `offer_ref` crosses as a hex string. The MongoDB adapter stores it as
 * the ObjectId the insert used before the move. Rows come back as stored.
 */

/** A record to append, as the service builds it. `offer_ref` is a hex id. */
export type ProgrammeRulesWrite = {
  source: string;
  programme_id: string;
  kind: ProgrammeRulesKind;
  sequence: number;
  allowed_methods: readonly string[];
  prohibited_methods: readonly string[];
  cashback: string;
  recorded_at: Date;
  programme_name?: string | null;
  terms_hash?: string | null;
  terms_text?: string | null;
  parse_status?: 'parsed' | 'unparsed' | null;
  offer_ref?: string | null;
  source_url?: string | null;
  checked_on?: Date | null;
  note?: string | null;
  recorded_by_id?: string | null;
  recorded_by_label?: string | null;
  against_terms_hash?: string | null;
  contradicts_partner_terms?: boolean;
};

export abstract class ProgrammeRulesPort {
  /**
   * The newest record for this programme and kind: highest sequence, then
   * newest `recorded_at`, then highest id. `null` when there is none. A
   * store failure throws.
   */
  abstract latest(
    source: string,
    programmeId: string,
    kind: ProgrammeRulesKind,
  ): Promise<ProgrammeRulesRow | null>;

  /**
   * Every record for these programme ids, this source and kind, sorted by
   * programme id then newest sequence. One query. The service splits the
   * ids. An empty id list answers `[]`. A store failure throws.
   */
  abstract findByProgrammes(
    source: string,
    kind: ProgrammeRulesKind,
    programmeIds: readonly string[],
  ): Promise<ProgrammeRulesRow[]>;

  /**
   * Appends one record. `true` when it was stored. `false` when that
   * sequence already exists, and the stored row is left as it is. Any
   * other failure throws, including a row the schema refuses.
   */
  abstract append(record: ProgrammeRulesWrite): Promise<boolean>;

  /**
   * This programme's records, newest `recorded_at` first and then highest
   * sequence, at most `limit` rows. A store failure throws.
   */
  abstract history(
    source: string,
    programmeId: string,
    limit: number,
  ): Promise<ProgrammeRulesRow[]>;

  /**
   * Live offers for the admin report: the catalogue liveness filter, plus
   * the admin's country clause when `countrySet` is not every market.
   * Sorted by `_id` ascending, at most one past the report cap, lean, and
   * only the fields the report reads. A store failure throws.
   */
  abstract findLiveForReport(
    countrySet: AdminCountrySet,
  ): Promise<ProgrammeRulesOfferRow[]>;

  /**
   * One offer by id, lean, with the same fields. `null` when there is no
   * such id. A store failure throws. The service does not call this for an
   * id that is not an ObjectId.
   */
  abstract findOfferById(id: string): Promise<ProgrammeRulesOfferRow | null>;
}
