/**
 * The PDPA port for saved shops and products (#6397 Part 2).
 * Export and erasure go through it. It does not read the shop catalogue.
 * MongoSavedItemsMemberDataAdapter is the MongoDB side.
 *
 * listForExport is every row of this member, oldest first, as the plain
 * fields the export reads: kind, ref and createdAt. The service renames
 * createdAt to savedAt. An id that is not a member id never reaches this
 * port. purge deletes every row and returns how many went. A store error
 * is rethrown so erasure can retry.
 */

export type SavedExportRow = {
  kind: unknown;
  ref: unknown;
  createdAt: unknown;
};

export abstract class SavedItemsMemberDataPort {
  /** Every saved row of this member, oldest first. Throws when the store cannot be read. */
  abstract listForExport(userId: string): Promise<SavedExportRow[]>;

  /** Delete every saved row of this member. Returns how many went. A store error is rethrown. */
  abstract purge(userId: string): Promise<number>;
}
