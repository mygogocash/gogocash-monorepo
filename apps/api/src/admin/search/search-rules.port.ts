import type { SearchRuleTreatment } from './search-rule.contract';

/**
 * SearchRulesPort: the data-access port of the search rules of
 * `admin/search` (#6402 Part 25b): the shop-targeted rules and the legacy
 * boost rules, which share one collection, and the reads of the shops
 * (offers) those rules point at. `SearchService` reads and writes them only
 * through it. `MongoSearchRulesAdapter` is the MongoDB side, and every
 * adapter runs `search-rules.port.contract.ts`. The shops belong to the offer
 * module; the admin module reads them in its own adapter, unchanged (#6402
 * question 2, option A).
 *
 * Every method is a call the service sent before the move, call for call.
 *
 * Rows: a row is the stored record with every field it holds, as stored; a
 * read of named fields answers the id and those fields only. A field the
 * record lacks is absent, and one stored as null stays null. The record's id
 * crosses as text, never as a store type: the 24 hex characters of an
 * ObjectId, and `String(_id)` of any other id.
 *
 * Ids: a rule id a method takes is 24 hex characters; the service checks the
 * id an admin sent (`requireObjectIdHex`) before it calls the port. A shop
 * id is text the service checked with `isValidObjectId`: 24 hex characters,
 * upper or lower case, which find the same shop.
 *
 * Failures: every method rejects when the store is down; none answers an
 * empty list or null for it. An add the store refuses (a missing or empty
 * shop id, a treatment other than pinned, boost or blocked, a negative
 * weight) rejects with the store's own error and stores nothing; the service
 * lets that error escape, as it always did (the route answers 500). No
 * method logs.
 *
 * Each method sends its command when it is called and settles when the store
 * answers. No method runs inside a transaction.
 */

/** A search rule (a stored boost rule record), as stored. */
export type SearchRuleRow = {
  _id: string;
  offer_id?: string;
  treatment?: SearchRuleTreatment;
  keywords?: string[];
  weight?: number;
  boost_weight?: number;
  reason?: string;
  is_active?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
  [field: string]: unknown;
};

/** The fields a rule write gives. */
export type SearchRuleFields = {
  offer_id?: string;
  treatment?: SearchRuleTreatment;
  keywords?: string[];
  weight?: number;
  boost_weight?: number;
  reason?: string;
  is_active?: boolean;
};

/** A rule's id and its shop id as stored, read alone. */
export type RuleOfferIdRow = {
  _id: string;
  offer_id?: string;
};

/** A shop's id and markets as stored, read alone. */
export type OfferMarketsRow = {
  _id: string;
  countries_iso?: string[];
  countries?: string;
};

/** A shop's id and two names as stored, read alone. */
export type OfferNamesRow = {
  _id: string;
  offer_name?: string;
  offer_name_display?: string;
};

/** A shop's id, two names and markets as stored, read alone. */
export type OfferNamesAndMarketsRow = OfferNamesRow & OfferMarketsRow;

export abstract class SearchRulesPort {
  /**
   * Every rule, the latest `updatedAt` first, and among rules with the same
   * `updatedAt`, the latest `createdAt` first. A rule with no `updatedAt`
   * (missing or null) comes after every rule that has one, and likewise for
   * `createdAt` among ties. Rules that tie on both come in no promised order.
   */
  abstract listRules(): Promise<SearchRuleRow[]>;

  /**
   * Every rule whose `is_active` is not `false`: true, missing or null. In
   * no promised order.
   */
  abstract activeRules(): Promise<SearchRuleRow[]>;

  /**
   * Every boost rule: a rule whose `treatment` is exactly `'boost'`, or that
   * has no `treatment` field at all (a legacy rule); a `treatment` stored as
   * null is neither. The highest `boost_weight` first; a rule with no
   * `boost_weight` (missing or null) comes last. Rules that tie come in no
   * promised order.
   */
  abstract listBoostRules(): Promise<SearchRuleRow[]>;

  /** The rule with this id, or null when none has it. */
  abstract rule(id: string): Promise<SearchRuleRow | null>;

  /**
   * The id and the stored `offer_id` of the rule with this id, and no other
   * field, or null when none has it. A rule with no `offer_id` answers its id
   * alone.
   */
  abstract ruleOfferId(id: string): Promise<RuleOfferIdRow | null>;

  /**
   * Adds a rule with `fields` as given, the schema's defaults where `fields`
   * leaves them out (`treatment` 'boost', `keywords` empty, `boost_weight` 1,
   * `is_active` true), and `createdAt` and `updatedAt` at the time of the
   * write. Answers the rule as stored. A missing or empty `offer_id`, a
   * `treatment` other than pinned, boost or blocked, and a negative `weight`
   * are refused.
   */
  abstract addRule(fields: SearchRuleFields): Promise<SearchRuleRow>;

  /**
   * Sets exactly `fields` on the rule with this id, and its `updatedAt` to
   * the time of the write, even when `fields` is empty or holds the stored
   * values. Values are stored as given, with no check of the rule's rules (an
   * empty `offer_id`, any `treatment` and a negative `weight` are stored).
   * Answers the rule after the write, or null when none has this id; nothing
   * is then written or created. The answer reads the rule as the schema
   * does: a field the rule does not store answers the schema's default where
   * it has one (`treatment` 'boost', `keywords` empty, `boost_weight` 1,
   * `is_active` true), while the write stores none of them. `fields` is the
   * object the caller keeps for its own record of what changed, so an
   * adapter never changes it.
   */
  abstract updateRule(
    id: string,
    fields: SearchRuleFields,
  ): Promise<SearchRuleRow | null>;

  /** Deletes the rule with this id. No rule with this id is not an error. */
  abstract deleteRule(id: string): Promise<void>;

  /**
   * The id and the markets (`countries_iso`, `countries`) of the shop with
   * this id, and no other field, or null when none has it.
   */
  abstract offerMarkets(id: string): Promise<OfferMarketsRow | null>;

  /**
   * The id, the two names (`offer_name`, `offer_name_display`) and the
   * markets of each shop whose id is one of `ids`, and no other field: each
   * shop once, in no promised order. An id no shop has is skipped, and an
   * empty list answers no shop.
   */
  abstract offersWithNamesAndMarkets(
    ids: readonly string[],
  ): Promise<OfferNamesAndMarketsRow[]>;

  /**
   * The id and the two names of each shop whose id is one of `ids`, and no
   * other field, as `offersWithNamesAndMarkets` reads them.
   */
  abstract offerNames(ids: readonly string[]): Promise<OfferNamesRow[]>;

  /**
   * The id and the markets of each shop whose id is one of `ids`, and no
   * other field, as `offersWithNamesAndMarkets` reads them.
   */
  abstract offerMarketsOf(ids: readonly string[]): Promise<OfferMarketsRow[]>;
}
