/**
 * The PDPA data-export port (#6399 Part 3). The export slot and the export
 * request rows go through it. `MongoPdpaExportAdapter` is the MongoDB side.
 * Ids cross as 24-character hex strings. No Mongoose document and no BSON
 * value comes back. Writes here run outside a transaction. A store failure
 * throws. The one named result is a slot that is already held: `held`, and
 * only for the duplicate key the service used to turn into "already being
 * prepared".
 */

export type ExportDelivery = 'attachment' | 'link';

export type ExportSlotClaim = {
  memberId: string;
  now: Date;
  /** A slot claimed strictly before this instant may be taken over. */
  staleBefore: Date;
  token: string;
};

export type ExportRequestInsert =
  | {
      status: 'failed';
      userId: string;
      requestedAt: Date;
      sizeBytes: number;
      mayHaveBeenDelivered: boolean;
    }
  | {
      status: 'sent';
      userId: string;
      requestedAt: Date;
      sizeBytes: number;
      delivery: ExportDelivery;
    };

/** The two fields the 24-hour check reads. */
export type CountedExportRequest = {
  status: string;
  mayHaveBeenDelivered?: boolean;
};

export abstract class PdpaExportPort {
  /**
   * Claims the member's slot: inserts it, or takes over one whose
   * `claimedAt` is strictly before `staleBefore`. A slot that is still held
   * answers `held`. Any other store failure throws, and does not answer
   * `held` for that.
   */
  abstract claimSlot(input: ExportSlotClaim): Promise<'claimed' | 'held'>;

  /**
   * Deletes the slot when its token is the one given. A missing slot
   * answers nothing and is not a failure. Throws when the store refuses
   * the delete.
   */
  abstract releaseSlot(memberId: string, token: string): Promise<void>;

  /**
   * Inserts one export request and returns its id. A failed row carries
   * `mayHaveBeenDelivered` and no delivery. A sent row carries `delivery`
   * and no `mayHaveBeenDelivered`. Throws when the store refuses the
   * insert, and does not answer an id for that.
   */
  abstract insertRequest(row: ExportRequestInsert): Promise<{ id: string }>;

  /**
   * The newest request of the member at or after `since` that counts toward
   * the day: a sent export, or a failed one that may have been delivered.
   * Newest `requestedAt` wins. The answer has `status` and, when the row
   * stores it, `mayHaveBeenDelivered`. No such row answers null. Throws
   * when the store cannot be read, and does not answer null for that.
   */
  abstract findLatestCounted(
    userId: string,
    since: Date,
  ): Promise<CountedExportRequest | null>;
}
