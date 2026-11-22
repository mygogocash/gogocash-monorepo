import type { ClientSession } from 'mongoose';

import type {
  CatalogueActor,
  CatalogueSweepSource,
  FeedVerdict,
} from './catalogue-visibility';

/**
 * Store operations for catalogue visibility and the cap-currency guard (#6398
 * Part 7a). Involve and Optimise still call the exported helpers with their
 * own models; this port is the contract surface for the affiliate adapter.
 */
export abstract class AffiliateCataloguePort {
  /** Last good count field, or undefined when the document is missing. */
  abstract readFeedBaseline(
    source: CatalogueSweepSource,
  ): Promise<unknown | null | undefined>;

  /** Upserts the baseline document for a finished verdict. Never throws. */
  abstract recordFeedVerdict(
    source: CatalogueSweepSource,
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void>;

  /** Hide sweep using this adapter's Offer model (no caller session). */
  abstract hideProgrammesMissingFromFeed(input: {
    filter: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: CatalogueActor;
    now: Date;
    session?: ClientSession;
  }): Promise<
    {
      _id: unknown;
      offer_id?: number;
      source?: string | null;
    }[]
  >;
}
