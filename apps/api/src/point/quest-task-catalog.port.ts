import type { Types } from 'mongoose';
import type { LinkedBrandNames } from 'src/offer/customer-offer-names';

export type QuestCatalogRow = Record<string, any>;
export type QuestCatalogOfferRow = Record<string, any>;

export type QuestTaskOfferCountries = { taskOfferCountries: boolean };

export abstract class QuestTaskCatalogPort {
  /** A live quest of any type, including a sponsor quest, or null. */
  abstract liveQuestById(
    id: Types.ObjectId,
    now: Date,
  ): Promise<QuestCatalogRow | null>;

  /** A quest in any state, optionally with its task offers' country fields. */
  abstract questForAdmin(
    id: Types.ObjectId,
    options: QuestTaskOfferCountries,
  ): Promise<QuestCatalogRow | null>;

  /** The newest live monthly quest by start date, then id, or null. */
  abstract liveMonthlyQuest(now: Date): Promise<QuestCatalogRow | null>;

  /** Projected active cashback offers for the given ids, in store order. */
  abstract activeOffersByIds(
    ids: Types.ObjectId[],
  ): Promise<QuestCatalogOfferRow[]>;

  /** Projected active offers with extra points, ordered by points, name and id. */
  abstract qualifyingLegacyOffers(
    limit: number,
  ): Promise<QuestCatalogOfferRow[]>;

  /** Names of enabled linked brands. An absent brand model yields an empty map. */
  abstract linkedBrandNames(
    offers: QuestCatalogOfferRow[],
  ): Promise<LinkedBrandNames>;
}
