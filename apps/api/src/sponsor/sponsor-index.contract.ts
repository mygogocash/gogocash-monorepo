import { isDeepStrictEqual } from 'node:util';

import { ATTRIBUTION_EVENT_COLLECTION } from './schemas/attribution-event.schema';
import { SPONSOR_INVOICE_COLLECTION } from './schemas/sponsor-invoice.schema';
import { SPONSOR_LINK_COLLECTION } from './schemas/sponsor-link.schema';

/**
 * Required sponsor-module indexes (#2464 MVP-E). Schemas set `autoIndex: false`;
 * `migrate:sponsor-indexes` creates these out of band.
 *
 * Exact names are load-bearing for dry-run/apply receipts — do not rename
 * without a coordinated migration.
 */
export type RequiredSponsorIndex = {
  collection: string;
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  unique?: true;
  partialFilterExpression?: Readonly<Record<string, unknown>>;
};

export type SponsorIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const SPONSOR_REQUIRED_INDEXES: readonly RequiredSponsorIndex[] = [
  {
    collection: SPONSOR_LINK_COLLECTION,
    name: 'uniq_sponsor_link_code',
    key: { code: 1 },
    unique: true,
  },
  {
    collection: ATTRIBUTION_EVENT_COLLECTION,
    name: 'uniq_attribution_conversion_confirm',
    key: { conversion_id: 1 },
    unique: true,
    partialFilterExpression: {
      type: 'confirm',
      conversion_id: { $type: 'string' },
    },
  },
  {
    collection: ATTRIBUTION_EVENT_COLLECTION,
    name: 'attribution_click_id_1',
    key: { click_id: 1 },
  },
  {
    collection: ATTRIBUTION_EVENT_COLLECTION,
    name: 'attribution_user_mission_occurred',
    key: { user_id_internal: 1, mission_id: 1, occurred_at: -1 },
  },
  {
    collection: ATTRIBUTION_EVENT_COLLECTION,
    name: 'uniq_attribution_saas_idempotency',
    key: { idempotency_key: 1 },
    unique: true,
    partialFilterExpression: {
      type: {
        $in: ['trial_started', 'activated', 'paid_converted'],
      },
      idempotency_key: { $type: 'string' },
    },
  },
  {
    collection: SPONSOR_INVOICE_COLLECTION,
    name: 'sponsor_invoice_campaign_kind',
    key: { campaign_id: 1, kind: 1 },
  },
];

export function sponsorIndexMatches(
  index: SponsorIndexInfo,
  required: RequiredSponsorIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    (required.unique ? index.unique === true : index.unique !== true) &&
    isDeepStrictEqual(
      index.partialFilterExpression,
      required.partialFilterExpression,
    ) &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}
