/**
 * Share's port of the data-access layer (#6397 Part 1). Quest cards read
 * through it. Shop cards stay on OfferService, the same `GET /offer/:id`
 * answer they used before. `MongoShareAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in `share.port.contract.ts`.
 *
 * A missing quest and a draft are both null. A store failure throws, and
 * the service still degrades that to the generic card.
 */

/** The named quest fields a share card may read. */
export type ShareQuestRow = {
  _id: unknown;
  quest_type?: unknown;
  description_en?: unknown;
  description_th?: unknown;
  end_date?: unknown;
  rewards?: unknown;
};

export abstract class SharePort {
  /**
   * The published quest with this id, or null when it is missing or a draft.
   * A plain row of the named card fields. Throws when the store cannot be read.
   */
  abstract findPublishedQuest(questId: string): Promise<ShareQuestRow | null>;
}
