import type { ClientSession } from 'mongoose';

import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import { RELEASABLE_QUARANTINE_REASONS } from 'src/common/conversion-status';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import { CLAIM_ATTACH_RAW_FIELDS } from './claim-attach-unattributed';
import {
  RELEASE_RECORD_FIELDS,
  type CashbackLockLogger,
  type ConversionIngestPort,
  type HoldKeepNoteWrite,
  type HoldKeepWrite,
  type MintIdentity,
  type MintNetwork,
  type PartnerReversalNotice,
} from './conversion-ingest.port';
import { HOLD_KEEP_FIELD, type LegacyHoldKeep } from './hold-keep-record';
import { HOLD_RELEASE_FIELD } from './hold-release-receipt';
import {
  CAP_CURRENCY_HOLD_FIELD,
  PROGRAMME_HOLD_FIELD,
} from './postback-attribution';

/**
 * The contract every `ConversionIngestPort` adapter keeps (#6466 Part 4, and
 * Part 5 for the conversion reads). The MongoDB adapter runs it on a real
 * replica set and on the in-memory fake; a Postgres adapter runs the same
 * suite.
 *
 * Every filter predicate of every read has a decoy: a row that meets every
 * other condition and differs in that one alone. Every branch of an either-or
 * (a source rule, the two partner ids, the identities of a link list) has a
 * row that only that branch matches. Every member-scoped read holds another
 * member's matching link. A sorted read is shown with its rows stored in an
 * order that is neither the sorted one nor its reverse, and with each decoy
 * older than the wanted link, so it would sort first. Every answer is checked
 * by its exact keys. A store failure rejects with an error whose message is
 * not the unfinished-port sentinel, so the red run, which points the port at a
 * stub that throws it, fails on the assertion. Data is synthetic.
 *
 * The conversion reads (Part 5) answer stored rows, so each is also checked by
 * what it leaves out: the stored rows hold every field any read selects and
 * several that none does, so a read whose selection widens, or drops a field,
 * fails on its exact keys, `raw` members included. A whole-row read is checked
 * against the whole stored row. A conversion id is a number here; the numeric
 * text the admin paths pass, and text that is no number, are checked in the
 * MongoDB spec, because only a real MongoDB casts them.
 *
 * The stamps (Part 6) answer nothing, so each is checked by the rows it leaves
 * behind, read back outside the port: the row it writes holds the stamp and
 * every field it held before, and every other row is exactly as it was stored,
 * its `updatedAt` included. A stamped row is compared without `updatedAt`,
 * which a store may set on the row it writes (Mongoose's timestamps do); the
 * MongoDB spec pins that it moves there and nowhere else. Every predicate of a
 * stamp's rule has a decoy row stored alone and again before the wanted row
 * (an update writes the first row it finds), every branch of an either-or has
 * a row only it matches, two rows that both qualify show that one is written,
 * and two stamps at once, over fresh rounds, leave one whole outcome.
 *
 * The activation and compensation reads (Part 7) are reads by id or by member.
 * A receipt read names the activation's id, so a decoy for any other
 * condition is the row under that id with the one condition broken, stored
 * alone; the decoy for the id is a row under another id, stored alone and
 * again before the wanted row. A receipt is judged at a time the call names,
 * and the edges of that time (at it, a millisecond before and after) each have
 * a row. Each compensation decoy is stored alone and again before the wanted
 * row and older than it, so a dropped condition or sort would answer it; each
 * order key asked for has a row that only it matches; the sorted read is shown
 * with its rows stored in neither time order. An activation answers the whole
 * stored row and a compensation exactly its id and creation time.
 */
const UNBUILT_PORT_SENTINEL = 'conversion-ingest port is not built';

type Row = Record<string, unknown>;

export interface ConversionIngestContractCapabilities {
  /** Whether the store allows multiple rows in `offers` with the same `(source, offer_id)` (Mongo yes; Postgres unique `source_1_offer_id_1` no). */
  supportsDuplicateOfferSourceKey?: boolean;
  /** Whether the store allows multiple rows in `conversions` with the same `conversion_id` (Mongo yes; Postgres unique `conversion_id_1` / `uniq_conversion_quest_payout_key` no). */
  supportsDuplicateConversionId?: boolean;
}

export interface ConversionIngestContractHarness {
  port(): ConversionIngestPort;
  reset(): Promise<void>;
  capabilities?: ConversionIngestContractCapabilities;
  /**
   * Catalogue rows, written outside the port. `_id` is 24-digit hex text, and
   * the harness stores it in the store's own id kind. A key a row lacks is
   * absent, and a key set to null is stored as null.
   */
  storeOffers(rows: Row[]): Promise<void>;
  /** Tracking links, written outside the port. `_id` and `user_id` are hex text, stored as the store's own id kind. */
  storeLinks(rows: Row[]): Promise<void>;
  /**
   * Conversion rows, written outside the port. `_id`, `user_id` and
   * `activation_event_id` are hex text, stored as the store's own id kind; a
   * key a row lacks is absent and a key set to null is stored as null. No
   * unique index is built, so rows of different networks may share a
   * conversion id, as they may in the collection.
   */
  storeConversions(rows: Row[]): Promise<void>;
  /**
   * Every stored conversion row, read outside the port, as the store keeps it
   * (ids in the store's own id kind), in no promised order (#6466 Part 6).
   */
  storedConversions(): Promise<Row[]>;
  /**
   * GoGoTrack activations, written outside the port (#6466 Part 7). `_id` is
   * hex text, stored as the store's own id kind; every other field is stored
   * as given, so a member id stays the text it is.
   */
  storeActivations(rows: Row[]): Promise<void>;
  /**
   * Wallet adjustments, the members' compensations among them, written outside
   * the port (#6466 Part 7). `_id` and `user_id` are hex text, stored as the
   * store's own id kind.
   */
  storeCompensations(rows: Row[]): Promise<void>;
  /**
   * Every stored wallet adjustment, the take-back and restore lines among
   * them, read outside the port, as the store keeps it, in no promised order
   * (#6466 Part 9).
   */
  storedAdjustments(): Promise<Row[]>;
  /**
   * Members, written outside the port (#6466 Part 9). `_id` and
   * `merged_into_user_id` are hex text, stored as the store's own id kind.
   */
  storeMembers(rows: Row[]): Promise<void>;
  /** The Fee Structure singleton, written outside the port (#6466 Part 9). `_id` is hex text. */
  storeFeeStructures(rows: Row[]): Promise<void>;
  /** Brand-terms versions, written outside the port (#6466 Part 9). `_id` is hex text. */
  storeTermsVersions(rows: Row[]): Promise<void>;
  /** A port over a store whose every read and write fails. */
  brokenPort(): ConversionIngestPort;
  /**
   * A port over the same stores as `port()`, except that every read of the
   * brand-terms history fails (#6466 Part 9).
   */
  portWithFailingTermsHistory(): ConversionIngestPort;
  /** The transaction port of the same store (#6466 Part 10). */
  transactions(): TransactionPort;
  /**
   * Runs `fn` in a transaction the caller opens on a session of its own, with
   * the token `mongoTokenFor` gives for it; commits when `fn` answers, aborts
   * and rethrows when it throws (#6466 Part 10).
   */
  callerTransaction(fn: (tx: TransactionToken) => Promise<void>): Promise<void>;
  /**
   * Runs `fn` with a session the caller holds and opens no transaction on,
   * and ends the session after `fn` (#6466 Part 10).
   */
  idleSession(fn: (session: ClientSession) => Promise<void>): Promise<void>;
  /**
   * Asserts that `caught` is the store failure `brokenPort()` raised, as the
   * store raised it and not an error made from it (#6466 Part 10, fix round
   * 1): on the fake, the very error object it was given; on MongoDB, the
   * driver's error class with its stable error code.
   */
  expectStoreFailure(caught: unknown): void;
}

/** A 24-digit hex id, the text of a row id or a member id. */
const hex = (n: number): string => `6466a${String(n).padStart(19, '0')}`;

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

/** A day of November 2026, at 05:00 UTC. */
const day = (d: number): Date => new Date(Date.UTC(2026, 10, d, 5));

async function expectRejection(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

/** A found row that holds `kept` exactly and `empty` with no value (absent or null), and nothing else. */
function expectFoundWithNoValue(
  found: unknown,
  empty: string,
  kept: Row = {},
): void {
  expect(found).not.toBeNull();
  expectPlainRow(found);
  const record = found as Row;
  const others = Object.keys(record).filter((key) => key !== empty);
  expect(others.sort()).toEqual(Object.keys(kept).sort());
  for (const [key, value] of Object.entries(kept)) {
    expect(record[key]).toEqual(value);
  }
  expect(record[empty] ?? null).toBeNull();
}

/** `[label, fields to set, fields to remove]`: the wanted row with one condition broken. */
type Decoy = [string, Row, string[]];

const MEMBER = hex(901);
const OTHER_MEMBER = hex(902);
/** The partner id Involve retargeted (it sits in `provider_offer_id` or `provider_merchant_id`). */
const PARTNER_ID = 4400;
/** A partner id no wanted row carries. */
const OTHER_PARTNER_ID = 6600;
const PARTNER_MERCHANT_ID = 5500;

/** The identity a member's link was issued under: offer 10, merchant 77. */
const DIRECT: MintIdentity = { offer_id: 10, merchant_id: 77 };
/** The relinked card's identity: offer 12, merchant 78. */
const RELINKED: MintIdentity = { offer_id: 12, merchant_id: 78 };

// ---- the stored rows ----------------------------------------------------------

/** The Involve catalogue row of offer 10, whose merchant is 77. */
const involveOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(301),
      offer_id: 10,
      merchant_id: 77,
      source: 'involve',
      offer_name: 'Synthetic Shop',
      provider_offer_id: OTHER_PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
      currency: 'THB',
      max_cap: 50,
    },
    over,
    omit,
  );

/** The Involve catalogue row (offer 12, merchant 78) that partner id 4400 was relinked to. */
const relinkedOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(311),
      offer_id: 12,
      merchant_id: 78,
      source: 'involve',
      offer_name: 'Relinked Shop',
      provider_offer_id: PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
      currency: 'THB',
    },
    over,
    omit,
  );

/** A legacy catalogue row of offer 10 with no source field, whose merchant is 79. */
const legacyOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(321),
      offer_id: 10,
      merchant_id: 79,
      offer_name: 'Legacy Shop',
      provider_offer_id: OTHER_PARTNER_ID,
      currency: 'THB',
    },
    over,
    omit,
  );

/** A manual catalogue row bound to partner offer 4400 and partner merchant 5500. */
const manualOffer = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(331),
      offer_id: 13,
      merchant_id: 80,
      source: 'manual',
      offer_name: 'Manual Shop',
      provider_offer_id: PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
    },
    over,
    omit,
  );

/** A tracking link of MEMBER under DIRECT, minted through Involve on day `n`. */
const link = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(500 + n),
      user_id: MEMBER,
      offer_id: DIRECT.offer_id,
      merchant_id: DIRECT.merchant_id,
      source: 'involve',
      destination_hash: `hash-${n}`,
      tracking_url: `https://track.example.test/${n}`,
      createdAt: day(n),
      updatedAt: day(n),
    },
    over,
    omit,
  );

/** A link the same in every way but one: it differs from the wanted link in that condition alone. */
const PREDICATE_DECOYS: Decoy[] = [
  ["another member's link", { user_id: OTHER_MEMBER }, []],
  ['a link for another offer', { offer_id: 11 }, []],
  ['a link for another merchant', { merchant_id: 76 }, []],
];

/** The sources an Involve mint is recorded under, each with a link only that branch matches. */
const INVOLVE_SOURCE_BRANCHES: Decoy[] = [
  ['an involve link', { source: 'involve' }, []],
  ['an Xtra click link', { source: 'involve_xtra_click' }, []],
  ['a legacy link with no source field', {}, ['source']],
];

/** Links that are not an Involve mint, whatever else they match. */
const INVOLVE_SOURCE_DECOYS: Decoy[] = [
  ['a link whose source is null', { source: null }, []],
  ['an optimise link', { source: 'optimise' }, []],
  ['an accesstrade link', { source: 'accesstrade' }, []],
];

const OTHER_NETWORKS: MintNetwork[] = ['optimise', 'accesstrade', 'impact'];

/** For a network other than Involve: links of every other source, and one with none. */
const otherNetworkDecoys = (network: MintNetwork): Decoy[] => [
  ...['involve', 'involve_xtra_click', 'optimise', 'accesstrade', 'impact']
    .filter((source) => source !== network)
    .map((source): Decoy => [
      `a link whose source is ${source}`,
      { source },
      [],
    ]),
  ['a link with no source field', {}, ['source']],
  ['a link whose source is null', { source: null }, []],
];

const sortedIds = (ids: string[]): string[] => [...ids].sort();

// ---- the stored conversions (Part 5) --------------------------------------------

/**
 * Stored conversion `n`: conversion id 7000 + n, row id `hex(700 + n)`, an
 * Involve order of MEMBER, with every field any conversion read selects and
 * several that none does (the amounts, the dates, `offer_id`, and the
 * partner's own payload in `raw`), so a read that widens or drops a field
 * shows in its exact keys.
 */
const conv = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(700 + n),
      conversion_id: 7000 + n,
      source: 'involve',
      provider_conversion_id: `ORDER-${n}`,
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      // Stored as false: this file is not a spec, so the #5305 drift guard reads
      // it as source and refuses a row written with the flag set.
      flagged: false,
      user_id: MEMBER,
      aff_sub1: `user_id:${MEMBER}`,
      offer_id: 10,
      merchant_id: 77,
      offer_name: 'Synthetic Shop',
      adv_sub1: `ADV1-${n}`,
      adv_sub2: `ADV2-${n}`,
      adv_sub3: `ADV3-${n}`,
      adv_sub4: `ADV4-${n}`,
      adv_sub5: `ADV5-${n}`,
      quest_synthetic_reward: false,
      reward_idempotency_key: `reward-key-${n}`,
      quest_payout_key: `payout-key-${n}`,
      [HOLD_RELEASE_FIELD]: {
        at: day(3),
        by: 'Synthetic Reviewer',
        reason: 'unmatched_attribution',
      },
      [HOLD_KEEP_FIELD]: {
        at: day(4),
        by: 'Synthetic Keeper',
        note: 'synthetic keep note',
      },
      [PROGRAMME_HOLD_FIELD]: day(5),
      [CAP_CURRENCY_HOLD_FIELD]: day(6),
      ingest_fx_rate: 0.03,
      original_currency: 'JPY',
      ingest_fx_pending: false,
      payout: 37.5,
      sale_amount: 1250.5,
      base_payout: 30,
      bonus_payout: 7.5,
      currency: 'THB',
      activation_event_id: hex(800 + n),
      attribution_source: 'gototrack',
      catalog_offer_id: 10,
      catalog_offer_source: 'manual',
      catalog_max_cap: 50,
      catalog_currency: 'THB',
      catalog_policy_version: 3,
      datetime_conversion: day(2),
      createdAt: day(2),
      updatedAt: day(2),
      raw: {
        hold_kept_at: '2026-11-04T05:00:00.000Z',
        hold_kept_by: 'Synthetic Keeper',
        hold_kept_note: 'synthetic keep note',
        released_at: '2026-11-03T05:00:00.000Z',
        released_by: 'Synthetic Reviewer',
        released_from_status: 'quarantined',
        release_note: 'synthetic release note',
        compensation_adjustment_id: `adjustment-${n}`,
        compensated_at: '2026-11-07T05:00:00.000Z',
        claim_attached_at: '2026-11-08T05:00:00.000Z',
        claim_attached_by: 'Synthetic Reviewer',
        claim_attached_user_id: MEMBER,
        claim_attach_order_id: `ORDER-${n}`,
        claim_attach_reason: 'synthetic claim reason',
        claim_attach_idempotency_key: `claim-key-${n}`,
        original_conversion_status: 'pending',
        partner_field: 'synthetic partner payload',
      },
    },
    over,
    omit,
  );

/**
 * A conversion the wanted row's decoy: `conv(n)` with another member, another
 * shop name and other amounts, and `over` and `omit` on top, so an answer from
 * the wrong row shows in its fields and not only in its keys.
 */
const decoyConv = (n: number, over: Row = {}, omit: string[] = []): Row =>
  conv(
    n,
    {
      user_id: OTHER_MEMBER,
      aff_sub1: `user_id:${OTHER_MEMBER}`,
      offer_name: 'Decoy Shop',
      payout: 1,
      ...over,
    },
    omit,
  );

/** Every field name a stored conversion carries that holds a store id. */
const CONVERSION_ID_FIELDS = ['_id', 'user_id', 'activation_event_id'];

/** The text of a store id, and any other value as it is. */
function idText(value: unknown): unknown {
  return value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
    ? (value as { toHexString(): string }).toHexString()
    : value;
}

/** A conversion with each id field as its text, so a stored row and an answer compare whatever id kind the store uses. */
function withIdText(stored: Row): Row {
  const copy: Row = { ...stored };
  for (const field of CONVERSION_ID_FIELDS) {
    if (field in copy) copy[field] = idText(copy[field]);
  }
  return copy;
}

/**
 * What a read that selects `paths` answers for `stored`: the row's `_id` and
 * each path the row has. A path under `raw` keeps `raw` an object that holds
 * only the selected members, empty when the row's `raw` holds none of them,
 * and absent when the row has no `raw`.
 */
function selecting(stored: Row, paths: readonly string[]): Row {
  const answer: Row = { _id: stored._id };
  for (const path of paths) {
    const [head, member] = path.split('.');
    if (member === undefined) {
      if (path in stored) answer[path] = stored[path];
      continue;
    }
    const nested = stored[head];
    if (
      nested !== null &&
      typeof nested === 'object' &&
      !Array.isArray(nested)
    ) {
      const target = (answer[head] ??= {}) as Row;
      if (member in (nested as Row)) target[member] = (nested as Row)[member];
    }
  }
  return answer;
}

/**
 * A stored row an answer must equal field for field, by its exact keys, and by
 * the exact members of its `raw`: nothing more and nothing less. A row that
 * is no plain object, or that holds a store type behind its id, fails.
 */
function expectStoredRow(found: unknown, expected: Row): void {
  expect(found).not.toBeNull();
  expectPlainRow(found);
  const answer = found as Row;
  expect(Object.keys(answer).sort()).toEqual(Object.keys(expected).sort());
  expect(Object.keys((answer.raw as Row | undefined) ?? {}).sort()).toEqual(
    Object.keys((expected.raw as Row | undefined) ?? {}).sort(),
  );
  expect(withIdText(answer)).toEqual(withIdText(expected));
}

/** The fields `postbackPredecessor` selects: the order fields are the key builder's own list. */
const PREDECESSOR_PATHS: readonly string[] = [
  'conversion_status',
  'flag_reason',
  'user_id',
  'aff_sub1',
  HOLD_RELEASE_FIELD,
  HOLD_KEEP_FIELD,
  'raw.hold_kept_at',
  PROGRAMME_HOLD_FIELD,
  CAP_CURRENCY_HOLD_FIELD,
  ...RELEASE_RECORD_FIELDS.map((field) => `raw.${field}`),
  'raw.compensation_adjustment_id',
  'raw.compensated_at',
  ...ORDER_NUMBER_KEY_FIELDS,
];

/** The fields `pinnedFxRow` selects. */
const PINNED_FX_PATHS: readonly string[] = [
  'ingest_fx_rate',
  'original_currency',
  'ingest_fx_pending',
  'flagged',
  'flag_reason',
  'payout',
  'sale_amount',
  'base_payout',
  'bonus_payout',
];

/** The fields `manualAttributionRow` selects. */
const MANUAL_ATTRIBUTION_PATHS: readonly string[] = [
  'offer_id',
  'merchant_id',
  'user_id',
  'aff_sub1',
  'activation_event_id',
  'attribution_source',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
];

/** The fields `claimAttachRow` selects. */
const CLAIM_ATTACH_PATHS: readonly string[] = [
  'attribution_source',
  'user_id',
  ...CLAIM_ATTACH_RAW_FIELDS.map((field) => `raw.${field}`),
];

/** Each way an Involve conversion row is stored, a row only that way matches. */
const INVOLVE_ROW_BRANCHES: Decoy[] = [
  ['an involve row', { source: 'involve' }, []],
  ['a legacy row whose source is null', { source: null }, []],
  ['a legacy row with no source field', {}, ['source']],
];

/** The networks whose rows are never an Involve row. */
const NON_INVOLVE_SOURCES = ['optimise', 'accesstrade', 'impact'] as const;

/** Every way a row's source can be stored, none of them excluded by a read that names no network. */
const ANY_SOURCE_ROWS: Decoy[] = [
  ['an involve row', { source: 'involve' }, []],
  ['an optimise row', { source: 'optimise' }, []],
  ['an accesstrade row', { source: 'accesstrade' }, []],
  ['an impact row', { source: 'impact' }, []],
  ['a row whose source is null', { source: null }, []],
  ['a row with no source field', {}, ['source']],
];

// ---- the partner-state stamps (Part 6) ---------------------------------------

/** The hex text of a conversion's `_id`: a fixture's own text, or the text of the id a store read back. */
const idOf = (stored: Row): string => idText(stored._id) as string;

/** `stored` without `key`. */
function without(stored: Row, key: string): Row {
  const copy: Row = { ...stored };
  delete copy[key];
  return copy;
}

/** A row out of its hold: `conv(n)` with a pending status and no partner word or stamp yet. */
const openConv = (n: number, over: Row = {}, omit: string[] = []): Row =>
  conv(n, { conversion_status: 'pending', ...over }, omit);

/** `decoyConv(n)` out of its hold. */
const openDecoy = (n: number, over: Row = {}, omit: string[] = []): Row =>
  decoyConv(n, { conversion_status: 'pending', ...over }, omit);

/** A row in approved: `conv(n)` with an approved status and no approval time yet. */
const approvedConv = (n: number, over: Row = {}, omit: string[] = []): Row =>
  conv(n, { conversion_status: 'approved', ...over }, omit);

/** `decoyConv(n)` in approved. */
const approvedDecoy = (n: number, over: Row = {}, omit: string[] = []): Row =>
  decoyConv(n, { conversion_status: 'approved', ...over }, omit);

/** The networks a stamp is checked for besides Involve, each with a sibling network whose row it must leave alone. */
const STAMP_NETWORKS: [string, string][] = [
  ['optimise', 'accesstrade'],
  ['impact', 'optimise'],
];

/** The networks whose rows never count as an Involve row, as decoys. */
const SIBLING_NETWORK_DECOYS: Decoy[] = NON_INVOLVE_SOURCES.map((source) => [
  `an ${source} row`,
  { source },
  [],
]);

/** A refusal a reviewed release records, and a second one that differs in every member. */
const REFUSAL = {
  at: new Date('2026-11-09T05:00:00.000Z'),
  reason: 'lifecycle_rejected',
  by: 'Synthetic Reviewer',
};
const OTHER_REFUSAL = {
  at: new Date('2026-11-10T05:00:00.000Z'),
  reason: 'lifecycle_quarantined',
  by: 'Another Reviewer',
};

/** `stored` with `refusal` set on its `raw`, every other member of `raw` kept, and a `raw` made when it had none. */
function refused(stored: Row, refusal: typeof REFUSAL): Row {
  return {
    ...stored,
    raw: {
      ...((stored.raw as Row | undefined) ?? {}),
      release_refused_at: refusal.at.toISOString(),
      release_refused_reason: refusal.reason,
      release_refused_by: refusal.by,
    },
  };
}

// ---- the activation and compensation reads (Part 7) ---------------------------

/** The order a member was compensated for, a second order, and an order no wanted row names. */
const ORDER_KEY = 'ORDER-11111111';
const SECOND_ORDER_KEY = 'ORDER-22222222';
const OTHER_ORDER_KEY = 'ORDER-99999999';

/** The order record a compensation for `key` carries. */
const compensatedOrder = (key: string): Row => ({
  partner: 'involve',
  offer_id: 10,
  merchant_id: 77,
  shop: 'Synthetic Shop',
  order_number: key,
  order_number_key: key,
});

/**
 * The member's compensation for ORDER_KEY, made on 12 Nov: a credit of the
 * compensation kind, with the fields an admin grant writes, none of which the
 * read answers but `_id` and `createdAt`.
 */
const compensation = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(1100 + n),
      user_id: MEMBER,
      type: 'credit',
      amount: 10,
      currency: 'THB',
      reason: 'Synthetic compensation',
      reward_kind: 'compensation',
      compensation_order: compensatedOrder(ORDER_KEY),
      admin_id: 'synthetic-admin',
      admin_name: 'Synthetic Admin',
      idempotency_key: `compensation-${n}`,
      createdAt: day(12),
      updatedAt: day(12),
    },
    over,
    omit,
  );

/**
 * What `orderCompensation` answers for `stored`: its id as text, and its
 * creation time as stored when the row has the field.
 */
function expectCompensation(found: unknown, stored: Row): void {
  const want: Row = {
    _id: idText(stored._id),
    ...('createdAt' in stored ? { createdAt: stored.createdAt } : {}),
  };
  expect(found).not.toBeNull();
  expectExactPortRow(found, Object.keys(want));
  expect(found).toEqual(want);
}

/** The time a manual-offer receipt is judged at: 17 Nov, 05:00 UTC. */
const RECEIPT_AT = day(17);

/** The value GoGoTrack stores for a manual-offer receipt (`MANUAL_OFFER_ACTIVATION_SOURCE`). */
const MANUAL_RECEIPT_SOURCE = 'shop_detail_manual';

/**
 * A live manual-offer receipt of the member for partner offer 4400, expiring
 * on 20 Nov, with the catalogue policy it was made under and the fields
 * GoGoTrack writes.
 */
const receipt = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(1200 + n),
      user_id: MEMBER,
      merchant_id: 'synthetic-manual',
      offer_id: 900001,
      network_merchant_id: PARTNER_MERCHANT_ID,
      provider_offer_id: PARTNER_ID,
      provider_merchant_id: PARTNER_MERCHANT_ID,
      catalog_offer_id: 900001,
      catalog_offer_source: 'manual',
      catalog_max_cap: 200,
      catalog_currency: 'THB',
      catalog_policy_version: 1,
      tracking_days: 30,
      source: MANUAL_RECEIPT_SOURCE,
      deeplink: 'https://go.example.test/m',
      expires_at: day(20),
      createdAt: day(1),
      updatedAt: day(1),
    },
    over,
    omit,
  );

/** A GoGoTrack activation of the member: a detected visit, no expiry and no catalogue policy. */
const gototrackActivation = (
  n: number,
  over: Row = {},
  omit: string[] = [],
): Row =>
  row(
    {
      _id: hex(1200 + n),
      user_id: MEMBER,
      detection_event_id: `detection-${n}`,
      merchant_id: 'synthetic-merchant',
      offer_id: 10,
      network_merchant_id: 77,
      source: 'gototrack',
      deeplink: 'https://go.example.test/a',
      createdAt: day(1),
      updatedAt: day(1),
    },
    over,
    omit,
  );

// ---- the helper-wrapped writes and the legacy upsert (Part 9) ----------------

/** The account MEMBER was merged into. */
const KEPT_MEMBER = hex(903);

/**
 * The switches the withdraw/ rules read on every call, cleared before each
 * Part 9 case and put back, key by key, after it.
 */
const PART9_SWITCHES = [
  'CASHBACK_LOCK_ENABLED',
  'PARTNER_REVERSAL_LINE_ENABLED',
  'PAID_ONLY_WITHDRAW_FROM',
  'BRAND_TERMS_HISTORY_FROM',
  'MAX_CAP_ENFORCE_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
] as const;

/** When the calling ingest started: a row first stored at or after it is a new purchase. */
const FIRST_STORED_FROM = day(1);
/** When the upsize cap is enforced from, before every purchase below. */
const ENFORCE_FROM = day(1);

/** The Fee Structure singleton: a 20% fee and a global Max cap of 100. */
const FEE_STRUCTURE: Row = { _id: hex(1301), system: 20, max_cap: 100 };

/**
 * Catalogue row `n` of offer 10 for `source`: a Max cap of 50, a member rate
 * of 8%, and an upsize cap of 80 from 1 to 3 Nov, Bangkok time.
 */
const catalogueOffer = (n: number, source: string, over: Row = {}): Row => ({
  _id: hex(1350 + n),
  offer_id: 10,
  merchant_id: 77,
  source,
  offer_name: `Synthetic Shop (${source})`,
  max_cap: 50,
  commission_store: '8%',
  upsize_max_cap: 80,
  upsize_start_date: '2026-11-01',
  upsize_end_date: '2026-11-03',
  ...over,
});

/**
 * The catalogue every Part 9 case reads: offer 10 for Optimise, stored
 * first, with numbers of its own, then the same offer for Involve. A join
 * that lost its source would answer the Optimise row's numbers.
 */
const CATALOGUE: Row[] = [
  catalogueOffer(1, 'optimise', {
    max_cap: 40,
    commission_store: '3%',
    upsize_max_cap: 70,
  }),
  catalogueOffer(2, 'involve'),
];

/**
 * A stored partner purchase: `conv(n)` with no manual click policy, so it
 * joins its catalogue row by its own source (Involve, offer 10).
 */
const purchase = (n: number, over: Row = {}, omit: string[] = []): Row =>
  conv(n, over, ['catalog_offer_source', ...omit]);

/** A stored Optimise purchase at the address `networkNotice(n)` names. */
const networkPurchase = (n: number, over: Row = {}, omit: string[] = []): Row =>
  purchase(
    n,
    {
      source: 'optimise',
      provider_account: 'acct-a',
      provider_conversion_id: `OPT-${n}`,
      ...over,
    },
    omit,
  );

/** The payload an Involve purchase stored as `conv(n)` is written from: the lifecycle writer finds it by its conversion id. */
const involveNotice = (n: number, over: Row = {}): Row => ({
  conversion_id: 7000 + n,
  source: 'involve',
  ...over,
});

/** The payload an Optimise purchase is written from: the lifecycle writer finds it by its source, partner account and partner order id. */
const networkNotice = (n: number, over: Row = {}): Row => ({
  conversion_id: 7000 + n,
  source: 'optimise',
  provider_account: 'acct-a',
  provider_conversion_id: `OPT-${n}`,
  ...over,
});

/** For a network payload: a stored row that differs from the wanted row in one part of its address alone. */
const NETWORK_ADDRESS_DECOYS: Decoy[] = [
  ['a row of another network', { source: 'accesstrade' }, []],
  ['a row under another partner account', { provider_account: 'acct-b' }, []],
  [
    'a row under another partner order id',
    { provider_conversion_id: 'OPT-2' },
    [],
  ],
];

/**
 * The whole partner payload the legacy path writes for conversion id 7001:
 * only fields the conversions schema declares, none of them a store id, each
 * with a value `conv(1)` does not hold.
 */
const legacyPayload = (over: Row = {}): Row => ({
  conversion_id: 7001,
  source: 'involve',
  provider_conversion_id: 'ORDER-1',
  conversion_status: 'pending',
  offer_id: 12,
  merchant_id: 78,
  offer_name: 'Legacy Shop',
  aff_sub1: `user_id:${MEMBER}`,
  adv_sub1: 'LEGACY-ADV1',
  payout: 12.5,
  sale_amount: 250,
  currency: 'USD',
  datetime_conversion: day(7),
  ...over,
});

/** A second payload for conversion id 7001, which differs from `legacyPayload()` in every field but the id and the source. */
const OTHER_LEGACY_PAYLOAD: Row = legacyPayload({
  provider_conversion_id: 'ORDER-9',
  conversion_status: 'approved',
  offer_id: 13,
  merchant_id: 79,
  offer_name: 'Second Shop',
  aff_sub1: `user_id:${OTHER_MEMBER}`,
  adv_sub1: 'SECOND-ADV1',
  payout: 44,
  sale_amount: 880,
  currency: 'THB',
  datetime_conversion: day(8),
});

/** The Shopee TH programme pair the shop stamp reads. */
const SHOPEE_TH = { offer_id: 5031, merchant_id: 103877 };

/** The payload of an Involve Shopee TH order whose `adv_sub5` names shop 123456789, a preferred shop, bought in the same shop. */
const shopNotice = (over: Row = {}): Row => ({
  conversion_id: 7001,
  source: 'involve',
  ...SHOPEE_TH,
  adv_sub5: '123456789|preferred|ordered_in_same_shop',
  ...over,
});

/** What the shop stamp writes for `shopNotice()`. */
const SHOP_FIELDS: Row = {
  provider_shop_id: '123456789',
  provider_shop_type: 'PREFERRED',
  provider_same_shop: true,
};

/** A stored Confirmed order with saved terms (a 20% fee, a Max cap of 50) and a payout of 100: its member cashback is 50. */
const confirmedOrder = (n: number, over: Row = {}, omit: string[] = []): Row =>
  purchase(
    n,
    {
      conversion_status: 'approved',
      terms_fee_percent: 20,
      terms_max_cap: 50,
      payout: 100,
      ...over,
    },
    omit,
  );

/** A logger that keeps the lines the cashback lock writes, by level. */
function lockLogger(): CashbackLockLogger & { lines: [string, string][] } {
  const lines: [string, string][] = [];
  return {
    lines,
    log: (message: unknown) => {
      lines.push(['log', String(message)]);
    },
    warn: (message: unknown) => {
      lines.push(['warn', String(message)]);
    },
  };
}

/** The notice a partner sends for MEMBER's Involve order 7001, in `status`, with the type of its reason stamped (#3131). */
const reversalNotice = (status: string, over: Row = {}): Row => ({
  conversion_id: 7001,
  source: 'involve',
  aff_sub1: `user_id:${MEMBER}`,
  conversion_status: status,
  rejection_reason_type: 'cancelled_or_returned',
  ...over,
});

/** A partner postback, the partner pull (the one authoritative read) and an admin write. */
const POSTBACK: PartnerReversalNotice = {
  adapter: 'postback',
  authoritative: false,
};
const PULL: PartnerReversalNotice = {
  adapter: 'authoritative_pull',
  authoritative: true,
};
const OPERATOR: PartnerReversalNotice = {
  adapter: 'admin',
  authoritative: false,
};

/** The take-back line key of episode `episode` of the order whose row id is the hex text `orderId`. */
const takeBackKey = (orderId: string, episode = 1): string =>
  `partner-reversal:${orderId}:${episode}:take_back`;

/** A take-back line of 50 THB on `member` for episode 1 of the order `orderId`, as the rule writes it. */
const takeBackLine = (
  n: number,
  orderId: string,
  member: string,
  over: Row = {},
): Row => ({
  _id: hex(1500 + n),
  user_id: member,
  type: 'debit',
  amount: 50,
  currency: 'THB',
  reason: 'Synthetic Shop notice: Order was cancelled or returned',
  admin_id: 'system:partner-reversal',
  admin_name: 'Partner notice (automatic)',
  idempotency_key: takeBackKey(orderId),
  partner_reversal: {
    kind: 'take_back',
    conversion_id: '7001',
    source: 'involve',
    episode: 1,
    partner_status: 'rejected',
    reason_type: 'cancelled_or_returned',
    brand: 'Synthetic Shop',
  },
  createdAt: day(9),
  updatedAt: day(9),
  ...over,
});

// ---- the Keep writes (Part 10) -------------------------------------------------

/** The members of `raw` a Keep stamps, the forensic copy of its record (#5218). */
const KEEP_STAMP_MEMBERS = ['hold_kept_at', 'hold_kept_by', 'hold_kept_note'];

/**
 * #6466 Part 10: an open hold. `conv(n)` with no release receipt, no Keep
 * record and no Keep stamp in `raw`, and `over` and `omit` on top. Every other
 * field and every other member of `raw` stays, so a write that moves one shows.
 */
const openHold = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const held = conv(n, {}, [HOLD_RELEASE_FIELD, HOLD_KEEP_FIELD]);
  const raw = { ...(held.raw as Row) };
  for (const member of KEEP_STAMP_MEMBERS) delete raw[member];
  return row({ ...held, raw }, over, omit);
};

/** The `raw` of `openHold(n)` with `members` on top. */
const holdRaw = (n: number, members: Row): Row => ({
  ...(openHold(n).raw as Row),
  ...members,
});

/**
 * `openHold(2)` under the wanted row's conversion id (7001), with `over` and
 * `omit` on top: the wanted hold with one condition broken.
 */
const holdDecoy = (over: Row = {}, omit: string[] = []): Row =>
  openHold(2, { conversion_id: 7001, ...over }, omit);

const KEEP: HoldKeepWrite = {
  keptBy: 'Synthetic Keeper',
  note: 'Asked the partner for the order export',
  now: day(20),
};

const OTHER_KEEP: HoldKeepWrite = {
  keptBy: 'Other Keeper',
  note: 'Waiting on the partner',
  now: day(21),
};

/** `stored` as a Keep leaves it: the record and the stamp in `raw`, and nothing else moved. */
function keptBy(stored: Row, keep: HoldKeepWrite = KEEP): Row {
  return {
    ...stored,
    [HOLD_KEEP_FIELD]: { at: keep.now, by: keep.keptBy, note: keep.note },
    raw: {
      ...(stored.raw as Row),
      hold_kept_at: keep.now.toISOString(),
      hold_kept_by: keep.keptBy,
      hold_kept_note: keep.note,
    },
  };
}

/** A hold that is not open, or not a hold: each differs from the wanted hold in one condition alone. */
const NOT_OPEN_HOLD_DECOYS: Decoy[] = [
  ['a row of another conversion id', { conversion_id: 7002 }, []],
  ['a row that is not held', { conversion_status: 'pending' }, []],
  ['a row with no status', {}, ['conversion_status']],
  [
    'a hold whose reason the reviewed release does not accept',
    { flag_reason: 'synthetic_other_reason' },
    [],
  ],
  ['a hold with no reason', {}, ['flag_reason']],
  ['a hold whose reason is null', { flag_reason: null }, []],
  [
    'a released hold',
    {
      [HOLD_RELEASE_FIELD]: {
        at: day(3),
        by: 'Synthetic Reviewer',
        reason: 'unmatched_attribution',
      },
    },
    [],
  ],
  [
    'a hold whose release receipt is stored as null',
    { [HOLD_RELEASE_FIELD]: null },
    [],
  ],
];

/** An open hold already kept, each way a Keep can show. */
const ALREADY_KEPT_DECOYS: Decoy[] = [
  [
    'a hold with the Keep record',
    {
      [HOLD_KEEP_FIELD]: {
        at: day(4),
        by: 'Synthetic Keeper',
        note: 'synthetic keep note',
      },
    },
    [],
  ],
  [
    'a hold whose Keep record is stored as null',
    { [HOLD_KEEP_FIELD]: null },
    [],
  ],
  [
    'a hold kept before the record existed (the stamp in raw alone)',
    {
      raw: holdRaw(2, {
        hold_kept_at: '2026-11-04T05:00:00.000Z',
        hold_kept_by: 'Synthetic Keeper',
        hold_kept_note: 'synthetic keep note',
      }),
    },
    [],
  ],
  [
    'a hold whose stamp in raw is stored as null',
    { raw: holdRaw(2, { hold_kept_at: null }) },
    [],
  ],
];

/** The first Keep of a kept hold with the record. */
const FIRST_KEEP: Row = {
  at: day(18),
  by: 'Synthetic Keeper',
  note: 'First keep note',
};

/**
 * A kept hold with the record: `openHold(n)` kept as `FIRST_KEEP` (record and
 * stamp), with `record` merged into its record, and `over` and `omit` on top.
 */
const keptHold = (
  n: number,
  record: Row = {},
  over: Row = {},
  omit: string[] = [],
): Row =>
  row(
    {
      ...openHold(n),
      [HOLD_KEEP_FIELD]: { ...FIRST_KEEP, ...record },
      raw: holdRaw(n, {
        hold_kept_at: (FIRST_KEEP.at as Date).toISOString(),
        hold_kept_by: FIRST_KEEP.by,
        hold_kept_note: FIRST_KEEP.note,
      }),
    },
    over,
    omit,
  );

/** The first Keep of a hold kept before the record existed, as its stamp in `raw` holds it. */
const LEGACY_KEEP: LegacyHoldKeep = {
  at: '2026-10-01T03:00:00.000Z',
  by: 'Legacy Keeper',
  note: 'Kept before the record existed',
};

/** A hold kept before the record existed: `openHold(n)` with the stamp in `raw` alone. */
const legacyHold = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      ...openHold(n),
      raw: holdRaw(n, {
        hold_kept_at: LEGACY_KEEP.at,
        hold_kept_by: LEGACY_KEEP.by,
        hold_kept_note: LEGACY_KEEP.note,
      }),
    },
    over,
    omit,
  );

const NOTE_CHANGE = {
  by: 'Synthetic Editor',
  note: 'Partner confirmed the order, still waiting on the export',
  now: day(22),
};

const OTHER_NOTE_CHANGE = {
  by: 'Other Editor',
  note: 'Partner asked for one more week',
  now: day(23),
};

/** The change of a note on the record at `version`, or from the stamp with `legacy`. */
const noteWrite = (
  version: number,
  legacy: LegacyHoldKeep | null = null,
  change = NOTE_CHANGE,
): HoldKeepNoteWrite => ({ ...change, version, legacy });

/** `stored`, a kept hold with the record, after a change of its note on `version`. */
function noteChangedOn(
  stored: Row,
  version: number,
  change = NOTE_CHANGE,
): Row {
  return {
    ...stored,
    [HOLD_KEEP_FIELD]: {
      ...(stored[HOLD_KEEP_FIELD] as Row),
      note_change: { note: change.note, by: change.by, at: change.now },
      version: version + 1,
    },
  };
}

/** `stored`, a hold kept before the record existed, after a change of its note: the record made from the stamp. */
function noteChangedFromStamp(stored: Row): Row {
  return {
    ...stored,
    [HOLD_KEEP_FIELD]: {
      ...LEGACY_KEEP,
      note_change: {
        note: NOTE_CHANGE.note,
        by: NOTE_CHANGE.by,
        at: NOTE_CHANGE.now,
      },
      version: 1,
    },
  };
}

/** The error a run's work throws after its write, so the run aborts with it. */
const AFTER_THE_WRITE = new Error('the work failed after the write');

/** What `run` rejected with. */
async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/**
 * Runs each write in a run of `transactions` of its own, all at once, and holds
 * every run open until all have written, so no run commits before the others
 * have staged their write (#6466 Part 10, fix round 1). Answers what each
 * write answered, in order.
 *
 * When a write or a run fails, the runs still waiting for the others are told
 * to throw, so their transactions roll back, and the helper returns only after
 * every run has settled, so no transaction stays open into the next test
 * (fix round 2). It then rejects with the first failure.
 */
export async function writesOpenTogether(
  transactions: TransactionPort,
  writes: Array<(tx: TransactionToken) => Promise<boolean>>,
): Promise<boolean[]> {
  let written = 0;
  let failure: { error: unknown } | undefined;
  let release!: () => void;
  let abort!: (error: unknown) => void;
  const allWritten = new Promise<void>((resolve, reject) => {
    release = resolve;
    abort = reject;
  });
  // A failure before any run waits on the barrier must not surface as unhandled.
  allWritten.catch(() => undefined);
  const fail = (error: unknown): never => {
    failure ??= { error };
    abort(error);
    throw error;
  };
  const settled = await Promise.allSettled(
    writes.map((write) =>
      transactions
        .run(async (tx) => {
          const answered = await write(tx).catch(fail);
          written += 1;
          if (written === writes.length) release();
          await allWritten;
          return answered;
        })
        .catch(fail),
    ),
  );
  if (failure) throw failure.error;
  return settled.map(
    (result) => (result as PromiseFulfilledResult<boolean>).value,
  );
}

export function describeConversionIngestPortContract(
  name: string,
  harness: () => ConversionIngestContractHarness,
): void {
  describe(`ConversionIngestPort contract: ${name}`, () => {
    let h: ConversionIngestContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** The stored conversion whose `_id` is the hex text `id`, read outside the port. */
    const storedRow = async (id: string): Promise<Row> => {
      const found = (await h.storedConversions()).find(
        (stored) => idText(stored._id) === id,
      );
      expect(found).toBeDefined();
      return found as Row;
    };

    /**
     * The stored conversions are `expected`, row for row by `_id`, with no row
     * made or lost. A row named in `stamped` is compared without `updatedAt`,
     * which a store may set on the row it writes; every other row must be
     * exactly as stored, `updatedAt` included. Keys, and the members of `raw`,
     * are compared exactly.
     */
    const expectStored = async (
      expected: Row[],
      stamped: readonly string[] = [],
    ): Promise<void> => {
      const rows = await h.storedConversions();
      expect(rows.map((stored) => idText(stored._id)).sort()).toEqual(
        expected.map(idOf).sort(),
      );
      for (const want of expected) {
        const found = rows.find((stored) => idText(stored._id) === idOf(want));
        const written = stamped.includes(idOf(want));
        const actual = written ? without(found as Row, 'updatedAt') : found;
        const wanted = written ? without(want, 'updatedAt') : want;
        expect(Object.keys(actual as Row).sort()).toEqual(
          Object.keys(wanted).sort(),
        );
        expect(
          Object.keys(((actual as Row).raw as Row | undefined) ?? {}).sort(),
        ).toEqual(Object.keys((wanted.raw as Row | undefined) ?? {}).sort());
        expect(withIdText(actual as Row)).toEqual(withIdText(wanted));
      }
    };

    describe('involveOfferMerchant', () => {
      it('returns the merchant id of the Involve row for the offer and nothing else: no store id, name, partner id or cap', async () => {
        await h.storeOffers([involveOffer()]);

        const found = await h.port().involveOfferMerchant(10);

        expectExactPortRow(found, ['merchant_id']);
        expect(found).toEqual({ merchant_id: 77 });
      });

      const DECOYS: Decoy[] = [
        ['a row for another offer', { offer_id: 11 }, []],
        ['a manual row', { source: 'manual' }, []],
        ['an optimise row', { source: 'optimise' }, []],
        ['a row with no source field', {}, ['source']],
        ['a row whose source is null', { source: null }, []],
      ];

      it.each(DECOYS)(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([
            involveOffer({ merchant_id: 99, ...over }, omit),
          ]);

          await expect(h.port().involveOfferMerchant(10)).resolves.toBeNull();
        },
      );

      it('answers the wanted row when a decoy of each kind is stored before it', async () => {
        if (h.capabilities?.supportsDuplicateOfferSourceKey === false) return;
        await h.storeOffers([
          ...DECOYS.map(([, over, omit], i) =>
            involveOffer(
              { _id: hex(340 + i), merchant_id: 90 + i, ...over },
              omit,
            ),
          ),
          involveOffer(),
        ]);

        await expect(h.port().involveOfferMerchant(10)).resolves.toEqual({
          merchant_id: 77,
        });
      });

      it('finds a row that has no merchant id, as a row whose merchant id has no value', async () => {
        await h.storeOffers([involveOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().involveOfferMerchant(10),
          'merchant_id',
        );
      });

      it('finds a row whose merchant id is stored as null, as a row whose merchant id has no value', async () => {
        await h.storeOffers([involveOffer({ merchant_id: null })]);

        expectFoundWithNoValue(
          await h.port().involveOfferMerchant(10),
          'merchant_id',
        );
      });

      it('answers null when the catalogue holds no row', async () => {
        await expect(h.port().involveOfferMerchant(10)).resolves.toBeNull();
      });
    });

    describe('relinkedInvolveOfferMerchant', () => {
      it('returns the merchant id of the Involve row bound to the partner id and nothing else', async () => {
        await h.storeOffers([relinkedOffer()]);

        const found = await h.port().relinkedInvolveOfferMerchant(PARTNER_ID);

        expectExactPortRow(found, ['merchant_id']);
        expect(found).toEqual({ merchant_id: 78 });
      });

      it.each<[string, Row]>([
        [
          'its partner offer id alone',
          {
            provider_offer_id: PARTNER_ID,
            provider_merchant_id: OTHER_PARTNER_ID,
          },
        ],
        [
          'its partner merchant id alone',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_ID,
          },
        ],
      ])('finds a row through %s', async (_label, over) => {
        await h.storeOffers([relinkedOffer(over)]);

        await expect(
          h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
        ).resolves.toEqual({ merchant_id: 78 });
      });

      it.each<Decoy>([
        ['a manual row', { source: 'manual' }, []],
        ['a row with no source field', {}, ['source']],
        ['a row whose source is null', { source: null }, []],
        [
          'a row that carries neither partner id',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_MERCHANT_ID,
          },
          [],
        ],
        [
          'a row whose own offer id is the partner id and neither partner id is',
          { offer_id: PARTNER_ID, provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
      ])(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([relinkedOffer(over, omit)]);

          await expect(
            h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
          ).resolves.toBeNull();
        },
      );

      it('finds a row that has no merchant id, as a row whose merchant id has no value', async () => {
        await h.storeOffers([relinkedOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
          'merchant_id',
        );
      });

      it('answers null when no row carries the partner id', async () => {
        await h.storeOffers([involveOffer()]);

        await expect(
          h.port().relinkedInvolveOfferMerchant(PARTNER_ID),
        ).resolves.toBeNull();
      });
    });

    describe('legacyOfferMerchant', () => {
      it('returns the merchant id of the row for the offer that has no source field, and nothing else', async () => {
        await h.storeOffers([legacyOffer()]);

        const found = await h.port().legacyOfferMerchant(10);

        expectExactPortRow(found, ['merchant_id']);
        expect(found).toEqual({ merchant_id: 79 });
      });

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        ['a manual row', { source: 'manual' }, []],
        ['a row whose source is null', { source: null }, []],
        ['a row for another offer', { offer_id: 11 }, []],
      ])(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([legacyOffer(over, omit)]);

          await expect(h.port().legacyOfferMerchant(10)).resolves.toBeNull();
        },
      );

      it('finds a legacy row that has no merchant id, as a row whose merchant id has no value', async () => {
        await h.storeOffers([legacyOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().legacyOfferMerchant(10),
          'merchant_id',
        );
      });

      it('answers null when the catalogue holds no row', async () => {
        await expect(h.port().legacyOfferMerchant(10)).resolves.toBeNull();
      });
    });

    describe('hasManualProviderBinding', () => {
      it('answers true for a manual row with the partner offer and merchant', async () => {
        await h.storeOffers([manualOffer()]);

        await expect(
          h.port().hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
        ).resolves.toBe(true);
      });

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        ['a row with no source field', {}, ['source']],
        [
          'a row for another partner offer',
          { provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
        [
          'a row for another partner merchant',
          { provider_merchant_id: 5501 },
          [],
        ],
        ['a row with no partner merchant', {}, ['provider_merchant_id']],
      ])(
        'answers false for %s when a partner merchant is given',
        async (_label, over, omit) => {
          await h.storeOffers([manualOffer(over, omit)]);

          await expect(
            h.port().hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
          ).resolves.toBe(false);
        },
      );

      it.each<Decoy>([
        ['the partner merchant', {}, []],
        ['another partner merchant', { provider_merchant_id: 5501 }, []],
        ['no partner merchant', {}, ['provider_merchant_id']],
      ])(
        'answers true for a manual row with %s when no partner merchant is given',
        async (_label, over, omit) => {
          await h.storeOffers([manualOffer(over, omit)]);

          await expect(
            h.port().hasManualProviderBinding(PARTNER_ID, null),
          ).resolves.toBe(true);
        },
      );

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        [
          'a row for another partner offer',
          { provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
      ])(
        'answers false for %s when no partner merchant is given',
        async (_label, over, omit) => {
          await h.storeOffers([manualOffer(over, omit)]);

          await expect(
            h.port().hasManualProviderBinding(PARTNER_ID, null),
          ).resolves.toBe(false);
        },
      );

      it('answers false when the catalogue holds no row', async () => {
        await expect(
          h.port().hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
        ).resolves.toBe(false);
        await expect(
          h.port().hasManualProviderBinding(PARTNER_ID, null),
        ).resolves.toBe(false);
      });
    });

    describe('relinkedInvolveCatalogueIdentity', () => {
      it("returns the relinked row's own offer id and merchant id and nothing else", async () => {
        await h.storeOffers([relinkedOffer()]);

        const found = await h
          .port()
          .relinkedInvolveCatalogueIdentity(PARTNER_ID);

        expectExactPortRow(found, ['offer_id', 'merchant_id']);
        expect(found).toEqual({ offer_id: 12, merchant_id: 78 });
      });

      it.each<Decoy>([
        ['an Involve row', { source: 'involve' }, []],
        ['a row whose source is null', { source: null }, []],
        ['a legacy row with no source field', {}, ['source']],
        [
          'a row bound through its partner offer id alone',
          {
            provider_offer_id: PARTNER_ID,
            provider_merchant_id: OTHER_PARTNER_ID,
          },
          [],
        ],
        [
          'a row bound through its partner merchant id alone',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_ID,
          },
          [],
        ],
      ])('finds %s', async (_label, over, omit) => {
        await h.storeOffers([relinkedOffer(over, omit)]);

        await expect(
          h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
        ).resolves.toEqual({ offer_id: 12, merchant_id: 78 });
      });

      it.each<Decoy>([
        ['a manual row', { source: 'manual' }, []],
        ['an optimise row', { source: 'optimise' }, []],
        [
          'a row that carries neither partner id',
          {
            provider_offer_id: OTHER_PARTNER_ID,
            provider_merchant_id: PARTNER_MERCHANT_ID,
          },
          [],
        ],
        [
          'a row whose own offer id is the partner id and neither partner id is',
          { offer_id: PARTNER_ID, provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
      ])(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeOffers([relinkedOffer(over, omit)]);

          await expect(
            h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
          ).resolves.toBeNull();
        },
      );

      it('finds a row that has no merchant id, with its offer id and a merchant id that has no value', async () => {
        await h.storeOffers([relinkedOffer({}, ['merchant_id'])]);

        expectFoundWithNoValue(
          await h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
          'merchant_id',
          { offer_id: 12 },
        );
      });

      it('answers null when no row carries the partner id', async () => {
        await h.storeOffers([involveOffer()]);

        await expect(
          h.port().relinkedInvolveCatalogueIdentity(PARTNER_ID),
        ).resolves.toBeNull();
      });
    });

    describe('hasMint', () => {
      it.each(INVOLVE_SOURCE_BRANCHES)(
        'counts %s as an Involve mint',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit)]);

          await expect(
            h.port().hasMint(MEMBER, 'involve', DIRECT),
          ).resolves.toBe(true);
        },
      );

      it.each(INVOLVE_SOURCE_DECOYS)(
        'does not count %s as an Involve mint',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit)]);

          await expect(
            h.port().hasMint(MEMBER, 'involve', DIRECT),
          ).resolves.toBe(false);
        },
      );

      it.each(OTHER_NETWORKS)(
        'counts a link whose source is %s for that network',
        async (network) => {
          await h.storeLinks([link(1, { source: network })]);

          await expect(h.port().hasMint(MEMBER, network, DIRECT)).resolves.toBe(
            true,
          );
        },
      );

      describe.each(OTHER_NETWORKS)('for %s', (network) => {
        it.each(otherNetworkDecoys(network))(
          'does not count %s',
          async (_label, over, omit) => {
            await h.storeLinks([link(1, over, omit)]);

            await expect(
              h.port().hasMint(MEMBER, network, DIRECT),
            ).resolves.toBe(false);
          },
        );
      });

      describe.each<MintNetwork>(['involve', ...OTHER_NETWORKS])(
        'on %s',
        (network) => {
          it.each(PREDICATE_DECOYS)(
            'does not count %s, which meets every other condition',
            async (_label, over, omit) => {
              await h.storeLinks([link(1, { source: network, ...over }, omit)]);

              await expect(
                h.port().hasMint(MEMBER, network, DIRECT),
              ).resolves.toBe(false);
            },
          );
        },
      );

      it('looks for the identity it is given: a link under the relinked card counts for that identity only', async () => {
        await h.storeLinks([link(1, RELINKED)]);

        await expect(
          h.port().hasMint(MEMBER, 'involve', RELINKED),
        ).resolves.toBe(true);
        await expect(h.port().hasMint(MEMBER, 'involve', DIRECT)).resolves.toBe(
          false,
        );
      });

      it('answers false when the member has no link', async () => {
        await expect(h.port().hasMint(MEMBER, 'involve', DIRECT)).resolves.toBe(
          false,
        );
      });
    });

    describe('firstMint', () => {
      it('returns the creation time of the oldest qualifying link and nothing else', async () => {
        // Stored in an order that is neither the sorted one nor its reverse.
        await h.storeLinks([link(3), link(1), link(2)]);

        const found = await h.port().firstMint(MEMBER, 'involve', DIRECT);

        expectExactPortRow(found, ['createdAt']);
        expect(found).toEqual({ createdAt: day(1) });
      });

      it.each(PREDICATE_DECOYS)(
        'passes over %s, though it is older',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit), link(5)]);

          await expect(
            h.port().firstMint(MEMBER, 'involve', DIRECT),
          ).resolves.toEqual({ createdAt: day(5) });
        },
      );

      it.each(INVOLVE_SOURCE_BRANCHES)(
        'finds %s on its own as an Involve mint',
        async (_label, over, omit) => {
          await h.storeLinks([link(4, over, omit)]);

          await expect(
            h.port().firstMint(MEMBER, 'involve', DIRECT),
          ).resolves.toEqual({ createdAt: day(4) });
        },
      );

      it.each(INVOLVE_SOURCE_DECOYS)(
        'passes over %s for Involve, though it is older',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit), link(5)]);

          await expect(
            h.port().firstMint(MEMBER, 'involve', DIRECT),
          ).resolves.toEqual({ createdAt: day(5) });
        },
      );

      describe.each(OTHER_NETWORKS)('for %s', (network) => {
        it('finds the oldest link whose source is the network', async () => {
          await h.storeLinks([
            link(6, { source: network }),
            link(4, { source: network }),
            link(5, { source: network }),
          ]);

          await expect(
            h.port().firstMint(MEMBER, network, DIRECT),
          ).resolves.toEqual({ createdAt: day(4) });
        });

        it.each(otherNetworkDecoys(network))(
          'passes over %s, though it is older',
          async (_label, over, omit) => {
            await h.storeLinks([
              link(1, over, omit),
              link(5, { source: network }),
            ]);

            await expect(
              h.port().firstMint(MEMBER, network, DIRECT),
            ).resolves.toEqual({ createdAt: day(5) });
          },
        );
      });

      it('answers a link with no creation time before every dated link, as a found row whose creation time has no value', async () => {
        await h.storeLinks([link(2), link(7, {}, ['createdAt']), link(1)]);

        expectFoundWithNoValue(
          await h.port().firstMint(MEMBER, 'involve', DIRECT),
          'createdAt',
        );
      });

      it('answers null when the member has no qualifying link', async () => {
        await h.storeLinks([link(1, { user_id: OTHER_MEMBER })]);

        await expect(
          h.port().firstMint(MEMBER, 'involve', DIRECT),
        ).resolves.toBeNull();
      });
    });

    describe('mintIds', () => {
      it('returns the id of each qualifying link as text', async () => {
        await h.storeLinks([link(1), link(2)]);

        const ids = await h.port().mintIds(MEMBER, 'involve', [DIRECT]);

        expect(ids.every((id) => typeof id === 'string')).toBe(true);
        expect(sortedIds(ids)).toEqual([hex(501), hex(502)]);
      });

      it('returns the links of every identity, each through a link only that identity matches', async () => {
        await h.storeLinks([link(1), link(2, RELINKED), link(3)]);

        expect(
          sortedIds(
            await h.port().mintIds(MEMBER, 'involve', [DIRECT, RELINKED]),
          ),
        ).toEqual([hex(501), hex(502), hex(503)]);
        expect(
          sortedIds(await h.port().mintIds(MEMBER, 'involve', [RELINKED])),
        ).toEqual([hex(502)]);
        expect(
          sortedIds(await h.port().mintIds(MEMBER, 'involve', [DIRECT])),
        ).toEqual([hex(501), hex(503)]);
      });

      it("matches an identity's offer and merchant together: a link with one identity's offer and the other's merchant is left out", async () => {
        await h.storeLinks([
          link(1, {
            offer_id: DIRECT.offer_id,
            merchant_id: RELINKED.merchant_id,
          }),
          link(2, {
            offer_id: RELINKED.offer_id,
            merchant_id: DIRECT.merchant_id,
          }),
          link(3),
        ]);

        expect(
          sortedIds(
            await h.port().mintIds(MEMBER, 'involve', [DIRECT, RELINKED]),
          ),
        ).toEqual([hex(503)]);
      });

      it('lists a link once when two identities are the same', async () => {
        await h.storeLinks([link(1)]);

        expect(
          await h.port().mintIds(MEMBER, 'involve', [DIRECT, DIRECT]),
        ).toEqual([hex(501)]);
      });

      it.each(PREDICATE_DECOYS)(
        'leaves out %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeLinks([link(1), link(2, over, omit)]);

          expect(
            await h.port().mintIds(MEMBER, 'involve', [DIRECT, RELINKED]),
          ).toEqual([hex(501)]);
        },
      );

      it('lists a link of each Involve source branch, and none whose source is null or another network', async () => {
        await h.storeLinks([
          ...INVOLVE_SOURCE_BRANCHES.map(([, over, omit], i) =>
            link(1 + i, over, omit),
          ),
          ...INVOLVE_SOURCE_DECOYS.map(([, over, omit], i) =>
            link(11 + i, over, omit),
          ),
        ]);

        expect(
          sortedIds(await h.port().mintIds(MEMBER, 'involve', [DIRECT])),
        ).toEqual([hex(501), hex(502), hex(503)]);
      });

      it.each(INVOLVE_SOURCE_BRANCHES)(
        'lists %s on its own',
        async (_label, over, omit) => {
          await h.storeLinks([link(1, over, omit)]);

          expect(await h.port().mintIds(MEMBER, 'involve', [DIRECT])).toEqual([
            hex(501),
          ]);
        },
      );

      describe.each(OTHER_NETWORKS)('for %s', (network) => {
        it('lists only the links whose source is the network', async () => {
          await h.storeLinks([
            link(1, { source: network }),
            ...otherNetworkDecoys(network).map(([, over, omit], i) =>
              link(11 + i, over, omit),
            ),
          ]);

          expect(await h.port().mintIds(MEMBER, network, [DIRECT])).toEqual([
            hex(501),
          ]);
        });

        it.each(PREDICATE_DECOYS)(
          'leaves out %s',
          async (_label, over, omit) => {
            await h.storeLinks([
              link(1, { source: network }),
              link(2, { source: network, ...over }, omit),
            ]);

            expect(await h.port().mintIds(MEMBER, network, [DIRECT])).toEqual([
              hex(501),
            ]);
          },
        );
      });

      it('answers an empty list when the member has no qualifying link', async () => {
        await h.storeLinks([link(1, { user_id: OTHER_MEMBER })]);

        await expect(
          h.port().mintIds(MEMBER, 'involve', [DIRECT]),
        ).resolves.toEqual([]);
      });
    });

    // ---- the conversion reads (Part 5) ---------------------------------------

    describe('networkOrderRow', () => {
      /** The id an Optimise order derives to, and the 31-bit id it was stored under before #3110. */
      const DERIVED = 4503599627370501;
      const LEGACY = 31000001;
      const order = (over: Row = {}, omit: string[] = []): Row =>
        conv(
          1,
          {
            source: 'optimise',
            provider_conversion_id: 'OPT-1',
            conversion_id: DERIVED,
            ...over,
          },
          omit,
        );
      const ask = (ids: number[] = [DERIVED, LEGACY]) =>
        h.port().networkOrderRow('optimise', 'OPT-1', ids);

      it('returns the row stored under the derived id, cut down to its conversion id: `_id` and `conversion_id` and nothing else', async () => {
        await h.storeConversions([order()]);

        expectStoredRow(
          await ask([DERIVED]),
          selecting(order(), ['conversion_id']),
        );
      });

      const IDS: [string, number, number][] = [
        ['the derived id', DERIVED, LEGACY],
        ['the legacy id', LEGACY, DERIVED],
      ];

      it.each(IDS)(
        'finds the row stored under %s when both ids are asked for',
        async (_label, stored) => {
          await h.storeConversions([order({ conversion_id: stored })]);

          expectStoredRow(
            await ask(),
            selecting(order({ conversion_id: stored }), ['conversion_id']),
          );
        },
      );

      it.each(IDS)(
        'does not find the row stored under %s when only the other id is asked for',
        async (_label, stored, other) => {
          await h.storeConversions([order({ conversion_id: stored })]);

          await expect(ask([other])).resolves.toBeNull();
        },
      );

      const DECOYS: Decoy[] = [
        [
          'a row under an id that was not asked for',
          { conversion_id: DERIVED + 1 },
          [],
        ],
        ['an accesstrade row', { source: 'accesstrade' }, []],
        ['an involve row', { source: 'involve' }, []],
        ['a row with no source field', {}, ['source']],
        ['a row whose source is null', { source: null }, []],
        [
          'a row of another partner order',
          { provider_conversion_id: 'OPT-2' },
          [],
        ],
        ['a row with no partner order id', {}, ['provider_conversion_id']],
      ];

      it.each(DECOYS)(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeConversions([
            decoyConv(1, { conversion_id: DERIVED, ...over }, omit),
          ]);

          await expect(ask([DERIVED])).resolves.toBeNull();
        },
      );

      it('answers the wanted row when a decoy of each kind is stored before it', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          ...DECOYS.map(([, over, omit], i) =>
            decoyConv(
              10 + i,
              {
                source: 'optimise',
                provider_conversion_id: 'OPT-1',
                conversion_id: DERIVED,
                ...over,
              },
              omit,
            ),
          ),
          order(),
        ]);

        expectStoredRow(
          await ask([DERIVED]),
          selecting(order(), ['conversion_id']),
        );
      });

      it('answers null when no row is stored', async () => {
        await expect(ask()).resolves.toBeNull();
      });
    });

    describe('postbackPredecessor', () => {
      it('returns the trust-state fields of the row and nothing else: not the amounts, the dates, the offer or the rest of `raw`', async () => {
        await h.storeConversions([conv(1)]);

        expectStoredRow(
          await h.port().postbackPredecessor(7001, 'involve', null),
          selecting(conv(1), PREDECESSOR_PATHS),
        );
      });

      it('answers a `raw` that holds none of the selected members as an empty object, and a row with no `raw` as a row with none', async () => {
        await h.storeConversions([
          conv(1, { raw: { partner_field: 'only partner text' } }),
          conv(2, {}, ['raw']),
        ]);

        const holdsNone = await h
          .port()
          .postbackPredecessor(7001, 'involve', null);
        const hasNone = await h
          .port()
          .postbackPredecessor(7002, 'involve', null);

        expectStoredRow(
          holdsNone,
          selecting(
            conv(1, { raw: { partner_field: 'x' } }),
            PREDECESSOR_PATHS,
          ),
        );
        expect((holdsNone as Row).raw).toEqual({});
        expectStoredRow(
          hasNone,
          selecting(conv(2, {}, ['raw']), PREDECESSOR_PATHS),
        );
        expect('raw' in (hasNone as Row)).toBe(false);
      });

      it('answers a field the row lacks as absent, and one stored as null as null', async () => {
        await h.storeConversions([
          conv(1, { flag_reason: null }, ['user_id', HOLD_KEEP_FIELD]),
        ]);

        const found = (await h
          .port()
          .postbackPredecessor(7001, 'involve', null)) as Row;

        expect('user_id' in found).toBe(false);
        expect(HOLD_KEEP_FIELD in found).toBe(false);
        expect(found.flag_reason).toBeNull();
      });

      describe('for involve', () => {
        it.each(INVOLVE_ROW_BRANCHES)(
          'finds %s',
          async (_label, over, omit) => {
            await h.storeConversions([conv(1, over, omit)]);

            expectStoredRow(
              await h.port().postbackPredecessor(7001, 'involve', null),
              selecting(conv(1, over, omit), PREDECESSOR_PATHS),
            );
          },
        );

        it.each(NON_INVOLVE_SOURCES)(
          'does not find an %s row with the same conversion id',
          async (source) => {
            await h.storeConversions([decoyConv(1, { source })]);

            await expect(
              h.port().postbackPredecessor(7001, 'involve', null),
            ).resolves.toBeNull();
          },
        );

        it('does not find a row under another conversion id', async () => {
          await h.storeConversions([decoyConv(2)]);

          await expect(
            h.port().postbackPredecessor(7001, 'involve', null),
          ).resolves.toBeNull();
        });

        it('answers the wanted row when a decoy of each kind is stored before it', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          await h.storeConversions([
            decoyConv(1, { _id: hex(740), source: 'optimise' }),
            decoyConv(1, { _id: hex(741), source: 'accesstrade' }),
            decoyConv(1, { _id: hex(742), source: 'impact' }),
            decoyConv(2, { _id: hex(743) }),
            conv(1),
          ]);

          expectStoredRow(
            await h.port().postbackPredecessor(7001, 'involve', null),
            selecting(conv(1), PREDECESSOR_PATHS),
          );
        });

        it('answers null when no row is stored', async () => {
          await expect(
            h.port().postbackPredecessor(7001, 'involve', null),
          ).resolves.toBeNull();
        });
      });

      describe.each(['optimise', 'impact'])('for %s', (network) => {
        const order = (over: Row = {}, omit: string[] = []): Row =>
          conv(1, { source: network, ...over }, omit);

        it('finds the row of that network with the partner order id', async () => {
          await h.storeConversions([order()]);

          expectStoredRow(
            await h.port().postbackPredecessor(7001, network, 'ORDER-1'),
            selecting(order(), PREDECESSOR_PATHS),
          );
        });

        const DECOYS: Decoy[] = [
          ['a row under another conversion id', { conversion_id: 7002 }, []],
          ['an involve row', { source: 'involve' }, []],
          [
            'a row of another network',
            { source: network === 'optimise' ? 'accesstrade' : 'optimise' },
            [],
          ],
          ['a row with no source field', {}, ['source']],
          ['a row whose source is null', { source: null }, []],
          [
            'a row of another partner order',
            { provider_conversion_id: 'ORDER-9' },
            [],
          ],
          ['a row with no partner order id', {}, ['provider_conversion_id']],
        ];

        it.each(DECOYS)(
          'does not find %s, which meets every other condition',
          async (_label, over, omit) => {
            await h.storeConversions([
              decoyConv(1, { source: network, ...over }, omit),
            ]);

            await expect(
              h.port().postbackPredecessor(7001, network, 'ORDER-1'),
            ).resolves.toBeNull();
          },
        );

        it('answers the wanted row when a decoy of each kind is stored before it', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          await h.storeConversions([
            ...DECOYS.map(([, over, omit], i) =>
              decoyConv(
                1,
                { _id: hex(750 + i), source: network, ...over },
                omit,
              ),
            ),
            order(),
          ]);

          expectStoredRow(
            await h.port().postbackPredecessor(7001, network, 'ORDER-1'),
            selecting(order(), PREDECESSOR_PATHS),
          );
        });

        it.each<[string, Row, string[]]>([
          ['another partner order', { provider_conversion_id: 'ORDER-9' }, []],
          ['no partner order id', {}, ['provider_conversion_id']],
        ])(
          'leaves the partner order id out of the match when it is null: finds a row with %s',
          async (_label, over, omit) => {
            await h.storeConversions([order(over, omit)]);

            expectStoredRow(
              await h.port().postbackPredecessor(7001, network, null),
              selecting(order(over, omit), PREDECESSOR_PATHS),
            );
          },
        );

        it('reads the empty text as a partner order id: it finds a row with that empty id and not one with another', async () => {
          await h.storeConversions([
            order({ _id: hex(790), provider_conversion_id: '' }),
          ]);
          await expect(
            h.port().postbackPredecessor(7001, network, 'ORDER-1'),
          ).resolves.toBeNull();
          expectStoredRow(
            await h.port().postbackPredecessor(7001, network, ''),
            selecting(
              order({ _id: hex(790), provider_conversion_id: '' }),
              PREDECESSOR_PATHS,
            ),
          );

          await h.reset();
          await h.storeConversions([order()]);
          await expect(
            h.port().postbackPredecessor(7001, network, ''),
          ).resolves.toBeNull();
        });

        it('answers null when no row is stored', async () => {
          await expect(
            h.port().postbackPredecessor(7001, network, 'ORDER-1'),
          ).resolves.toBeNull();
        });
      });
    });

    describe('the legacy forms of source, stored together on their own ids', () => {
      // Row 1 is an involve row, row 2 has a null source and row 3 has no source
      // field; each id also holds a decoy of another network. A read that takes
      // `$in: ['involve', null]` finds all three, and `manualAttributionRow`
      // (`$exists: false`) finds rows 1 and 3 and not row 2.
      const INVOLVE = conv(1);
      const NULL_SOURCE = conv(2, { source: null });
      const NO_SOURCE = conv(3, {}, ['source']);
      const seed = () =>
        h.storeConversions([
          INVOLVE,
          NULL_SOURCE,
          NO_SOURCE,
          decoyConv(1, { _id: hex(741), source: 'optimise' }),
          decoyConv(2, { _id: hex(742), source: 'accesstrade' }),
          decoyConv(3, { _id: hex(743), source: 'impact' }),
        ]);
      const WANTED: [number, Row][] = [
        [7001, INVOLVE],
        [7002, NULL_SOURCE],
        [7003, NO_SOURCE],
      ];

      it.each(WANTED)(
        'postbackPredecessor for involve finds the row of conversion id %s, not its decoy',
        async (id, wanted) => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          await seed();

          expectStoredRow(
            await h.port().postbackPredecessor(id, 'involve', null),
            selecting(wanted, PREDECESSOR_PATHS),
          );
        },
      );

      it.each(WANTED)(
        'involveConversionRow finds the row of conversion id %s, not its decoy',
        async (id, wanted) => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          await seed();

          expectStoredRow(await h.port().involveConversionRow(id), wanted);
        },
      );

      it.each(WANTED)(
        'claimAttachRow finds the row of conversion id %s, not its decoy',
        async (id, wanted) => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          await seed();

          expectStoredRow(
            await h.port().claimAttachRow(id),
            selecting(wanted, CLAIM_ATTACH_PATHS),
          );
        },
      );

      it('manualAttributionRow finds the involve row and the row with no source field, and not the row whose source is null', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await seed();

        expectStoredRow(
          await h.port().manualAttributionRow(7001),
          selecting(INVOLVE, MANUAL_ATTRIBUTION_PATHS),
        );
        await expect(h.port().manualAttributionRow(7002)).resolves.toBeNull();
        expectStoredRow(
          await h.port().manualAttributionRow(7003),
          selecting(NO_SOURCE, MANUAL_ATTRIBUTION_PATHS),
        );
      });
    });

    describe('pinnedFxRow', () => {
      it('returns the pinned-rate fields of the row and nothing else: not the member, the offer, the dates or `raw`', async () => {
        await h.storeConversions([conv(1)]);

        expectStoredRow(
          await h.port().pinnedFxRow(7001),
          selecting(conv(1), PINNED_FX_PATHS),
        );
      });

      it.each(ANY_SOURCE_ROWS)(
        'finds %s, as the read names no network',
        async (_label, over, omit) => {
          await h.storeConversions([conv(1, over, omit)]);

          expectStoredRow(
            await h.port().pinnedFxRow(7001),
            selecting(conv(1, over, omit), PINNED_FX_PATHS),
          );
        },
      );

      it('does not find a row under another conversion id', async () => {
        await h.storeConversions([decoyConv(2)]);

        await expect(h.port().pinnedFxRow(7001)).resolves.toBeNull();
      });

      it('answers the wanted row when a row under another id is stored before it', async () => {
        await h.storeConversions([decoyConv(2), decoyConv(3), conv(1)]);

        expectStoredRow(
          await h.port().pinnedFxRow(7001),
          selecting(conv(1), PINNED_FX_PATHS),
        );
      });

      it('answers a field the row lacks as absent', async () => {
        await h.storeConversions([
          conv(1, {}, ['ingest_fx_rate', 'ingest_fx_pending', 'base_payout']),
        ]);

        expectStoredRow(
          await h.port().pinnedFxRow(7001),
          selecting(
            conv(1, {}, ['ingest_fx_rate', 'ingest_fx_pending', 'base_payout']),
            PINNED_FX_PATHS,
          ),
        );
      });

      it('answers null when no row is stored', async () => {
        await expect(h.port().pinnedFxRow(7001)).resolves.toBeNull();
      });
    });

    describe('manualAttributionRow', () => {
      it('returns the attribution and catalogue-policy fields of the row and nothing else', async () => {
        await h.storeConversions([conv(1)]);

        expectStoredRow(
          await h.port().manualAttributionRow(7001),
          selecting(conv(1), MANUAL_ATTRIBUTION_PATHS),
        );
      });

      const BRANCHES: Decoy[] = [
        ['an involve row', { source: 'involve' }, []],
        ['a legacy row with no source field', {}, ['source']],
      ];

      it.each(BRANCHES)('finds %s', async (_label, over, omit) => {
        await h.storeConversions([conv(1, over, omit)]);

        expectStoredRow(
          await h.port().manualAttributionRow(7001),
          selecting(conv(1, over, omit), MANUAL_ATTRIBUTION_PATHS),
        );
      });

      // `source: null` has the field, and "no source field" is the only legacy
      // form this read takes (`$exists: false`): the three reads that take
      // `$in: ['involve', null]` find such a row, and this one does not.
      const DECOYS: Decoy[] = [
        ['a row whose source is null', { source: null }, []],
        ['an optimise row', { source: 'optimise' }, []],
        ['an accesstrade row', { source: 'accesstrade' }, []],
        ['an impact row', { source: 'impact' }, []],
        ['a row under another conversion id', { conversion_id: 7002 }, []],
      ];

      it.each(DECOYS)(
        'does not find %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeConversions([decoyConv(1, over, omit)]);

          await expect(h.port().manualAttributionRow(7001)).resolves.toBeNull();
        },
      );

      it('answers the wanted row when a decoy of each kind is stored before it', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          ...DECOYS.map(([, over, omit], i) =>
            decoyConv(1, { _id: hex(760 + i), ...over }, omit),
          ),
          conv(1),
        ]);

        expectStoredRow(
          await h.port().manualAttributionRow(7001),
          selecting(conv(1), MANUAL_ATTRIBUTION_PATHS),
        );
      });

      it('answers a field the row lacks as absent', async () => {
        await h.storeConversions([
          conv(1, {}, ['activation_event_id', 'catalog_max_cap']),
        ]);

        expectStoredRow(
          await h.port().manualAttributionRow(7001),
          selecting(
            conv(1, {}, ['activation_event_id', 'catalog_max_cap']),
            MANUAL_ATTRIBUTION_PATHS,
          ),
        );
      });

      it('answers null when no row is stored', async () => {
        await expect(h.port().manualAttributionRow(7001)).resolves.toBeNull();
      });
    });

    describe('conversionRow', () => {
      it('returns the whole stored row, every field it has, and its `raw` whole', async () => {
        await h.storeConversions([conv(1)]);

        expectStoredRow(await h.port().conversionRow(7001), conv(1));
      });

      it.each(ANY_SOURCE_ROWS)(
        'finds %s, as the read names no network',
        async (_label, over, omit) => {
          await h.storeConversions([conv(1, over, omit)]);

          expectStoredRow(
            await h.port().conversionRow(7001),
            conv(1, over, omit),
          );
        },
      );

      it('returns a row that holds only some fields as those fields', async () => {
        const sparse = conv(1, {}, [
          'raw',
          HOLD_RELEASE_FIELD,
          'payout',
          'activation_event_id',
        ]);
        await h.storeConversions([sparse]);

        expectStoredRow(await h.port().conversionRow(7001), sparse);
      });

      it('does not find a row under another conversion id', async () => {
        await h.storeConversions([decoyConv(2)]);

        await expect(h.port().conversionRow(7001)).resolves.toBeNull();
      });

      it('answers the wanted row when rows under other ids are stored before it', async () => {
        await h.storeConversions([decoyConv(2), decoyConv(3), conv(1)]);

        expectStoredRow(await h.port().conversionRow(7001), conv(1));
      });

      it('answers null when no row is stored', async () => {
        await expect(h.port().conversionRow(7001)).resolves.toBeNull();
      });
    });

    describe('involveConversionRow', () => {
      it('returns the whole stored row, every field it has, and its `raw` whole', async () => {
        await h.storeConversions([conv(1)]);

        expectStoredRow(await h.port().involveConversionRow(7001), conv(1));
      });

      it.each(INVOLVE_ROW_BRANCHES)('finds %s', async (_label, over, omit) => {
        await h.storeConversions([conv(1, over, omit)]);

        expectStoredRow(
          await h.port().involveConversionRow(7001),
          conv(1, over, omit),
        );
      });

      it.each(NON_INVOLVE_SOURCES)(
        'does not find an %s row with the same conversion id',
        async (source) => {
          await h.storeConversions([decoyConv(1, { source })]);

          await expect(h.port().involveConversionRow(7001)).resolves.toBeNull();
        },
      );

      it('does not find a row under another conversion id', async () => {
        await h.storeConversions([decoyConv(2)]);

        await expect(h.port().involveConversionRow(7001)).resolves.toBeNull();
      });

      it('answers the wanted row when a decoy of each kind is stored before it', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          ...NON_INVOLVE_SOURCES.map((source, i) =>
            decoyConv(1, { _id: hex(770 + i), source }),
          ),
          decoyConv(2, { _id: hex(775) }),
          conv(1),
        ]);

        expectStoredRow(await h.port().involveConversionRow(7001), conv(1));
      });

      it('answers null when no row is stored', async () => {
        await expect(h.port().involveConversionRow(7001)).resolves.toBeNull();
      });
    });

    describe('conversionRowCount', () => {
      it('answers 0 when no row carries the id', async () => {
        await h.storeConversions([decoyConv(2)]);

        await expect(h.port().conversionRowCount(7001)).resolves.toBe(0);
      });

      it('answers 1 for one row', async () => {
        await h.storeConversions([conv(1), decoyConv(2)]);

        await expect(h.port().conversionRowCount(7001)).resolves.toBe(1);
      });

      it('answers 2 for two rows of different networks that share the id, and does not count a row under another id', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          conv(1),
          conv(1, { _id: hex(731), source: 'optimise' }),
          decoyConv(2),
        ]);

        await expect(h.port().conversionRowCount(7001)).resolves.toBe(2);
      });

      it.each(ANY_SOURCE_ROWS)(
        'counts %s, as the read names no network',
        async (_label, over, omit) => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          await h.storeConversions([
            conv(1, { _id: hex(741), source: 'involve' }),
            conv(1, { _id: hex(742), ...over }, omit),
          ]);

          await expect(h.port().conversionRowCount(7001)).resolves.toBe(2);
        },
      );

      it('answers 3 for three rows that share the id', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          conv(1),
          conv(1, { _id: hex(731), source: 'optimise' }),
          conv(1, { _id: hex(732) }, ['source']),
        ]);

        await expect(h.port().conversionRowCount(7001)).resolves.toBe(3);
      });
    });

    describe('claimAttachRow', () => {
      it('returns the claim-attach fields of the row and nothing else: not the amounts, the offer or the rest of `raw`', async () => {
        await h.storeConversions([conv(1)]);

        expectStoredRow(
          await h.port().claimAttachRow(7001),
          selecting(conv(1), CLAIM_ATTACH_PATHS),
        );
      });

      it('answers a `raw` that holds none of the claim-attach members as an empty object, and a row with no `raw` as a row with none', async () => {
        await h.storeConversions([
          conv(1, { raw: { partner_field: 'only partner text' } }),
          conv(2, {}, ['raw']),
        ]);

        const holdsNone = await h.port().claimAttachRow(7001);
        const hasNone = await h.port().claimAttachRow(7002);

        expect((holdsNone as Row).raw).toEqual({});
        expect('raw' in (hasNone as Row)).toBe(false);
        expectStoredRow(
          holdsNone,
          selecting(
            conv(1, { raw: { partner_field: 'x' } }),
            CLAIM_ATTACH_PATHS,
          ),
        );
        expectStoredRow(
          hasNone,
          selecting(conv(2, {}, ['raw']), CLAIM_ATTACH_PATHS),
        );
      });

      it.each(INVOLVE_ROW_BRANCHES)('finds %s', async (_label, over, omit) => {
        await h.storeConversions([conv(1, over, omit)]);

        expectStoredRow(
          await h.port().claimAttachRow(7001),
          selecting(conv(1, over, omit), CLAIM_ATTACH_PATHS),
        );
      });

      it.each(NON_INVOLVE_SOURCES)(
        'does not find an %s row with the same conversion id',
        async (source) => {
          await h.storeConversions([decoyConv(1, { source })]);

          await expect(h.port().claimAttachRow(7001)).resolves.toBeNull();
        },
      );

      it('does not find a row under another conversion id', async () => {
        await h.storeConversions([decoyConv(2)]);

        await expect(h.port().claimAttachRow(7001)).resolves.toBeNull();
      });

      it('answers the wanted row when a decoy of each kind is stored before it', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          ...NON_INVOLVE_SOURCES.map((source, i) =>
            decoyConv(1, { _id: hex(780 + i), source }),
          ),
          decoyConv(2, { _id: hex(785) }),
          conv(1),
        ]);

        expectStoredRow(
          await h.port().claimAttachRow(7001),
          selecting(conv(1), CLAIM_ATTACH_PATHS),
        );
      });

      it('answers null when no row is stored', async () => {
        await expect(h.port().claimAttachRow(7001)).resolves.toBeNull();
      });
    });

    describe('stampPartnerStatus', () => {
      it('sets the word on the row and changes no other field of it', async () => {
        const wanted = openConv(1);
        await h.storeConversions([wanted]);

        await h.port().stampPartnerStatus(7001, 'involve', 'paid');

        await expectStored(
          [{ ...wanted, partner_status: 'paid' }],
          [idOf(wanted)],
        );
      });

      describe('for involve', () => {
        const DECOYS: Decoy[] = [
          ['a row under another conversion id', { conversion_id: 7002 }, []],
          ...SIBLING_NETWORK_DECOYS,
          ['a held row', { conversion_status: 'quarantined' }, []],
          ['a row that holds the word already', { partner_status: 'paid' }, []],
        ];
        const BRANCHES: Decoy[] = [
          ...INVOLVE_ROW_BRANCHES,
          ['an approved row', { conversion_status: 'approved' }, []],
          ['a rejected row', { conversion_status: 'rejected' }, []],
          ['a row with no status field', {}, ['conversion_status']],
          ['a row whose status is null', { conversion_status: null }, []],
          ['a row whose word is null', { partner_status: null }, []],
          ['a row with another word', { partner_status: 'approved' }, []],
        ];

        it.each(DECOYS)(
          'leaves %s as it was: it meets every other condition',
          async (_label, over, omit) => {
            const decoy = openDecoy(1, over, omit);
            await h.storeConversions([decoy]);

            await h.port().stampPartnerStatus(7001, 'involve', 'paid');

            await expectStored([decoy]);
          },
        );

        it.each(BRANCHES)('writes %s', async (_label, over, omit) => {
          const wanted = openConv(1, over, omit);
          await h.storeConversions([wanted]);

          await h.port().stampPartnerStatus(7001, 'involve', 'paid');

          await expectStored(
            [{ ...wanted, partner_status: 'paid' }],
            [idOf(wanted)],
          );
        });

        it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const decoys = DECOYS.map(([, over, omit], i) =>
            openDecoy(1, { _id: hex(740 + i), ...over }, omit),
          );
          const wanted = openConv(1);
          await h.storeConversions([...decoys, wanted]);

          await h.port().stampPartnerStatus(7001, 'involve', 'paid');

          await expectStored(
            [...decoys, { ...wanted, partner_status: 'paid' }],
            [idOf(wanted)],
          );
        });
      });

      describe.each(STAMP_NETWORKS)('for %s', (network, sibling) => {
        const DECOYS: Decoy[] = [
          ['a row under another conversion id', { conversion_id: 7002 }, []],
          ['an involve row', { source: 'involve' }, []],
          [`a ${sibling} row`, { source: sibling }, []],
          ['a row with no source field', {}, ['source']],
          ['a row whose source is null', { source: null }, []],
          ['a held row', { conversion_status: 'quarantined' }, []],
          [
            'a row that holds the word already',
            { partner_status: 'approved' },
            [],
          ],
        ];

        it('sets the word on the row of that network', async () => {
          const wanted = openConv(1, { source: network });
          await h.storeConversions([wanted]);

          await h.port().stampPartnerStatus(7001, network, 'approved');

          await expectStored(
            [{ ...wanted, partner_status: 'approved' }],
            [idOf(wanted)],
          );
        });

        it.each(DECOYS)(
          'leaves %s as it was: it meets every other condition',
          async (_label, over, omit) => {
            const decoy = openDecoy(1, { source: network, ...over }, omit);
            await h.storeConversions([decoy]);

            await h.port().stampPartnerStatus(7001, network, 'approved');

            await expectStored([decoy]);
          },
        );

        it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const decoys = DECOYS.map(([, over, omit], i) =>
            openDecoy(1, { _id: hex(750 + i), source: network, ...over }, omit),
          );
          const wanted = openConv(1, { source: network });
          await h.storeConversions([...decoys, wanted]);

          await h.port().stampPartnerStatus(7001, network, 'approved');

          await expectStored(
            [...decoys, { ...wanted, partner_status: 'approved' }],
            [idOf(wanted)],
          );
        });
      });

      it('writes one row when two qualify, and leaves the other as it was', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        const involveRow = openConv(1);
        const legacyRow = openConv(1, { _id: hex(731), source: null });
        await h.storeConversions([involveRow, legacyRow]);

        await h.port().stampPartnerStatus(7001, 'involve', 'paid');

        const written = (await h.storedConversions())
          .filter((stored) => stored.partner_status === 'paid')
          .map((stored) => idText(stored._id) as string);
        expect(written).toHaveLength(1);
        await expectStored(
          [involveRow, legacyRow].map((stored) =>
            idOf(stored) === written[0]
              ? { ...stored, partner_status: 'paid' }
              : stored,
          ),
          written,
        );
      });

      it('two stamps at once with two words leave one of them whole, over fresh rounds', async () => {
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          const decoy = openDecoy(2);
          const wanted = openConv(1);
          await h.storeConversions([decoy, wanted]);

          await Promise.all([
            h.port().stampPartnerStatus(7001, 'involve', 'paid'),
            h.port().stampPartnerStatus(7001, 'involve', 'approved'),
          ]);

          const word = (await storedRow(idOf(wanted))).partner_status;
          expect(['paid', 'approved']).toContain(word);
          await expectStored(
            [decoy, { ...wanted, partner_status: word }],
            [idOf(wanted)],
          );
        }
      });
    });

    describe('stampPartnerPaidTime', () => {
      const AT = day(9);

      it('sets the paid time to the time given and changes no other field of the row', async () => {
        const wanted = openConv(1);
        await h.storeConversions([wanted]);

        await h.port().stampPartnerPaidTime(7001, AT);

        await expectStored(
          [{ ...wanted, partner_paid_at: AT }],
          [idOf(wanted)],
        );
      });

      const DECOYS: Decoy[] = [
        ['a row under another conversion id', { conversion_id: 7002 }, []],
        ...SIBLING_NETWORK_DECOYS,
        ['a held row', { conversion_status: 'quarantined' }, []],
        ['a row that holds a paid time', { partner_paid_at: day(8) }, []],
      ];
      const BRANCHES: Decoy[] = [
        ...INVOLVE_ROW_BRANCHES,
        ['a row whose paid time is null', { partner_paid_at: null }, []],
        ['an approved row', { conversion_status: 'approved' }, []],
        ['a row with no status field', {}, ['conversion_status']],
        ['a row whose status is null', { conversion_status: null }, []],
      ];

      it.each(DECOYS)(
        'leaves %s as it was: it meets every other condition',
        async (_label, over, omit) => {
          const decoy = openDecoy(1, over, omit);
          await h.storeConversions([decoy]);

          await h.port().stampPartnerPaidTime(7001, AT);

          await expectStored([decoy]);
        },
      );

      it.each(BRANCHES)('writes %s', async (_label, over, omit) => {
        const wanted = openConv(1, over, omit);
        await h.storeConversions([wanted]);

        await h.port().stampPartnerPaidTime(7001, AT);

        await expectStored(
          [{ ...wanted, partner_paid_at: AT }],
          [idOf(wanted)],
        );
      });

      it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        const decoys = DECOYS.map(([, over, omit], i) =>
          openDecoy(1, { _id: hex(740 + i), ...over }, omit),
        );
        const wanted = openConv(1);
        await h.storeConversions([...decoys, wanted]);

        await h.port().stampPartnerPaidTime(7001, AT);

        await expectStored(
          [...decoys, { ...wanted, partner_paid_at: AT }],
          [idOf(wanted)],
        );
      });

      it('keeps the first paid time: a later stamp does not move it', async () => {
        const wanted = openConv(1);
        await h.storeConversions([wanted]);

        await h.port().stampPartnerPaidTime(7001, AT);
        const first = await storedRow(idOf(wanted));
        await h.port().stampPartnerPaidTime(7001, day(10));

        await expectStored([first]);
      });

      it('writes one row when two qualify, and leaves the other as it was', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        const involveRow = openConv(1);
        const legacyRow = openConv(1, { _id: hex(731) }, ['source']);
        await h.storeConversions([involveRow, legacyRow]);

        await h.port().stampPartnerPaidTime(7001, AT);

        const written = (await h.storedConversions())
          .filter((stored) => stored.partner_paid_at instanceof Date)
          .map((stored) => idText(stored._id) as string);
        expect(written).toHaveLength(1);
        await expectStored(
          [involveRow, legacyRow].map((stored) =>
            idOf(stored) === written[0]
              ? { ...stored, partner_paid_at: AT }
              : stored,
          ),
          written,
        );
      });

      it('two stamps at once store one of their times, and a later stamp moves it no more, over fresh rounds', async () => {
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          const decoy = openDecoy(2);
          const wanted = openConv(1);
          await h.storeConversions([decoy, wanted]);
          const times = [day(10), day(9)];

          await Promise.all(
            times.map((time) => h.port().stampPartnerPaidTime(7001, time)),
          );

          const stamped = await storedRow(idOf(wanted));
          expect(times).toContainEqual(stamped.partner_paid_at);
          await expectStored(
            [decoy, { ...wanted, partner_paid_at: stamped.partner_paid_at }],
            [idOf(wanted)],
          );
          await h.port().stampPartnerPaidTime(7001, day(11));
          await expectStored([decoy, stamped]);
        }
      });
    });

    describe('stampApprovedTime', () => {
      const AT = day(9);

      it('sets the approval time to the time given and changes no other field of the row', async () => {
        const wanted = approvedConv(1);
        await h.storeConversions([wanted]);

        await h.port().stampApprovedTime(7001, 'involve', AT, null);

        await expectStored(
          [{ ...wanted, partner_approved_at: AT }],
          [idOf(wanted)],
        );
      });

      describe('for involve, with no creation bound', () => {
        const DECOYS: Decoy[] = [
          ['a row under another conversion id', { conversion_id: 7002 }, []],
          ...SIBLING_NETWORK_DECOYS,
          ['a pending row', { conversion_status: 'pending' }, []],
          ['a rejected row', { conversion_status: 'rejected' }, []],
          ['a held row', { conversion_status: 'quarantined' }, []],
          ['a row with no status field', {}, ['conversion_status']],
          ['a row whose status is null', { conversion_status: null }, []],
          [
            'a row that holds an approval time',
            { partner_approved_at: day(8) },
            [],
          ],
        ];
        const BRANCHES: Decoy[] = [
          ...INVOLVE_ROW_BRANCHES,
          ['a row stored as paid', { conversion_status: 'paid' }, []],
          [
            'a row whose approval time is null',
            { partner_approved_at: null },
            [],
          ],
          ['a row created long before', { createdAt: day(1) }, []],
          ['a row with no creation time', {}, ['createdAt']],
        ];

        it.each(DECOYS)(
          'leaves %s as it was: it meets every other condition',
          async (_label, over, omit) => {
            const decoy = approvedDecoy(1, over, omit);
            await h.storeConversions([decoy]);

            await h.port().stampApprovedTime(7001, 'involve', AT, null);

            await expectStored([decoy]);
          },
        );

        it.each(BRANCHES)('writes %s', async (_label, over, omit) => {
          const wanted = approvedConv(1, over, omit);
          await h.storeConversions([wanted]);

          await h.port().stampApprovedTime(7001, 'involve', AT, null);

          await expectStored(
            [{ ...wanted, partner_approved_at: AT }],
            [idOf(wanted)],
          );
        });

        it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const decoys = DECOYS.map(([, over, omit], i) =>
            approvedDecoy(1, { _id: hex(740 + i), ...over }, omit),
          );
          const wanted = approvedConv(1);
          await h.storeConversions([...decoys, wanted]);

          await h.port().stampApprovedTime(7001, 'involve', AT, null);

          await expectStored(
            [...decoys, { ...wanted, partner_approved_at: AT }],
            [idOf(wanted)],
          );
        });
      });

      describe.each(STAMP_NETWORKS)(
        'for %s, with no creation bound',
        (network, sibling) => {
          const DECOYS: Decoy[] = [
            ['a row under another conversion id', { conversion_id: 7002 }, []],
            ['an involve row', { source: 'involve' }, []],
            [`a ${sibling} row`, { source: sibling }, []],
            ['a row with no source field', {}, ['source']],
            ['a row whose source is null', { source: null }, []],
            ['a pending row', { conversion_status: 'pending' }, []],
            [
              'a row that holds an approval time',
              { partner_approved_at: day(8) },
              [],
            ],
          ];

          it('sets the approval time on the row of that network', async () => {
            const wanted = approvedConv(1, { source: network });
            await h.storeConversions([wanted]);

            await h.port().stampApprovedTime(7001, network, AT, null);

            await expectStored(
              [{ ...wanted, partner_approved_at: AT }],
              [idOf(wanted)],
            );
          });

          it.each(DECOYS)(
            'leaves %s as it was: it meets every other condition',
            async (_label, over, omit) => {
              const decoy = approvedDecoy(
                1,
                { source: network, ...over },
                omit,
              );
              await h.storeConversions([decoy]);

              await h.port().stampApprovedTime(7001, network, AT, null);

              await expectStored([decoy]);
            },
          );

          it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            const decoys = DECOYS.map(([, over, omit], i) =>
              approvedDecoy(
                1,
                { _id: hex(750 + i), source: network, ...over },
                omit,
              ),
            );
            const wanted = approvedConv(1, { source: network });
            await h.storeConversions([...decoys, wanted]);

            await h.port().stampApprovedTime(7001, network, AT, null);

            await expectStored(
              [...decoys, { ...wanted, partner_approved_at: AT }],
              [idOf(wanted)],
            );
          });
        },
      );

      describe('with a creation bound', () => {
        const FROM = day(5);
        const BOUND_DECOYS: Decoy[] = [
          ['a row created before the bound', { createdAt: day(4) }, []],
          ['a row with no creation time', {}, ['createdAt']],
          ['a row whose creation time is null', { createdAt: null }, []],
          [
            'a row whose creation time is text after the bound',
            { createdAt: '2026-11-06T05:00:00.000Z' },
            [],
          ],
        ];
        const BOUND_BRANCHES: Decoy[] = [
          ['a row created at the bound', { createdAt: day(5) }, []],
          ['a row created after the bound', { createdAt: day(6) }, []],
        ];

        it.each(BOUND_DECOYS)(
          'leaves %s as it was: it meets every other condition',
          async (_label, over, omit) => {
            const decoy = approvedDecoy(1, over, omit);
            await h.storeConversions([decoy]);

            await h.port().stampApprovedTime(7001, 'involve', AT, FROM);

            await expectStored([decoy]);
          },
        );

        it.each(BOUND_BRANCHES)('writes %s', async (_label, over, omit) => {
          const wanted = approvedConv(1, over, omit);
          await h.storeConversions([wanted]);

          await h.port().stampApprovedTime(7001, 'involve', AT, FROM);

          await expectStored(
            [{ ...wanted, partner_approved_at: AT }],
            [idOf(wanted)],
          );
        });

        it('still reads the rest of the rule: leaves a pending row and another network row created after the bound', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const pending = approvedDecoy(1, {
            conversion_status: 'pending',
            createdAt: day(6),
          });
          const sibling = approvedDecoy(1, {
            _id: hex(741),
            source: 'optimise',
            createdAt: day(6),
          });
          await h.storeConversions([pending, sibling]);

          await h.port().stampApprovedTime(7001, 'involve', AT, FROM);

          await expectStored([pending, sibling]);
        });

        it('writes the wanted row of another network when a row created before the bound is stored before it', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const early = approvedDecoy(1, {
            source: 'impact',
            createdAt: day(4),
          });
          const wanted = approvedConv(1, {
            _id: hex(741),
            source: 'impact',
            createdAt: day(6),
          });
          await h.storeConversions([early, wanted]);

          await h.port().stampApprovedTime(7001, 'impact', AT, FROM);

          await expectStored(
            [early, { ...wanted, partner_approved_at: AT }],
            [idOf(wanted)],
          );
        });

        it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const decoys = BOUND_DECOYS.map(([, over, omit], i) =>
            approvedDecoy(1, { _id: hex(740 + i), ...over }, omit),
          );
          const wanted = approvedConv(1, { createdAt: day(6) });
          await h.storeConversions([...decoys, wanted]);

          await h.port().stampApprovedTime(7001, 'involve', AT, FROM);

          await expectStored(
            [...decoys, { ...wanted, partner_approved_at: AT }],
            [idOf(wanted)],
          );
        });
      });

      it('keeps the first approval time: a later stamp does not move it', async () => {
        const wanted = approvedConv(1);
        await h.storeConversions([wanted]);

        await h.port().stampApprovedTime(7001, 'involve', AT, null);
        const first = await storedRow(idOf(wanted));
        await h.port().stampApprovedTime(7001, 'involve', day(10), null);

        await expectStored([first]);
      });

      it('writes one row when two qualify, and leaves the other as it was', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        const involveRow = approvedConv(1);
        const legacyRow = approvedConv(1, { _id: hex(731), source: null });
        await h.storeConversions([involveRow, legacyRow]);

        await h.port().stampApprovedTime(7001, 'involve', AT, null);

        const written = (await h.storedConversions())
          .filter((stored) => stored.partner_approved_at instanceof Date)
          .map((stored) => idText(stored._id) as string);
        expect(written).toHaveLength(1);
        await expectStored(
          [involveRow, legacyRow].map((stored) =>
            idOf(stored) === written[0]
              ? { ...stored, partner_approved_at: AT }
              : stored,
          ),
          written,
        );
      });

      it('two stamps at once store one of their times, and a later stamp moves it no more, over fresh rounds', async () => {
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          const decoy = approvedDecoy(2);
          const wanted = approvedConv(1);
          await h.storeConversions([decoy, wanted]);
          const times = [day(10), day(9)];

          await Promise.all(
            times.map((time) =>
              h.port().stampApprovedTime(7001, 'involve', time, null),
            ),
          );

          const stamped = await storedRow(idOf(wanted));
          expect(times).toContainEqual(stamped.partner_approved_at);
          await expectStored(
            [
              decoy,
              { ...wanted, partner_approved_at: stamped.partner_approved_at },
            ],
            [idOf(wanted)],
          );
          await h.port().stampApprovedTime(7001, 'involve', day(11), null);
          await expectStored([decoy, stamped]);
        }
      });
    });

    describe('stampReleaseRefusal', () => {
      it('sets the three refusal members of `raw`, as the ISO text of the time, and keeps every other member of `raw` and every other field', async () => {
        const wanted = conv(1);
        await h.storeConversions([wanted]);

        await h.port().stampReleaseRefusal(7001, REFUSAL);

        await expectStored([refused(wanted, REFUSAL)], [idOf(wanted)]);
        expect((await storedRow(idOf(wanted))).raw).toMatchObject({
          release_refused_at: '2026-11-09T05:00:00.000Z',
        });
      });

      it.each(ANY_SOURCE_ROWS)(
        'writes %s, as the stamp names no network',
        async (_label, over, omit) => {
          const wanted = conv(1, over, omit);
          await h.storeConversions([wanted]);

          await h.port().stampReleaseRefusal(7001, REFUSAL);

          await expectStored([refused(wanted, REFUSAL)], [idOf(wanted)]);
        },
      );

      it.each<Decoy>([
        ['a held row', { conversion_status: 'quarantined' }, []],
        ['an approved row', { conversion_status: 'approved' }, []],
        ['a rejected row', { conversion_status: 'rejected' }, []],
        ['a row with no status field', {}, ['conversion_status']],
      ])(
        'writes %s: nothing but the conversion id guards it',
        async (_label, over, omit) => {
          const wanted = conv(1, over, omit);
          await h.storeConversions([wanted]);

          await h.port().stampReleaseRefusal(7001, REFUSAL);

          await expectStored([refused(wanted, REFUSAL)], [idOf(wanted)]);
        },
      );

      it('replaces an earlier refusal on the row with the new one', async () => {
        const wanted = refused(conv(1), OTHER_REFUSAL);
        await h.storeConversions([wanted]);

        await h.port().stampReleaseRefusal(7001, REFUSAL);

        await expectStored([refused(wanted, REFUSAL)], [idOf(wanted)]);
      });

      it('gives a row with no `raw` a `raw` that holds the three members only', async () => {
        const wanted = conv(1, {}, ['raw']);
        await h.storeConversions([wanted]);

        await h.port().stampReleaseRefusal(7001, REFUSAL);

        await expectStored([refused(wanted, REFUSAL)], [idOf(wanted)]);
        expect(
          Object.keys((await storedRow(idOf(wanted))).raw as Row).sort(),
        ).toEqual([
          'release_refused_at',
          'release_refused_by',
          'release_refused_reason',
        ]);
      });

      it('leaves a row under another conversion id as it was', async () => {
        const decoy = decoyConv(2);
        await h.storeConversions([decoy]);

        await h.port().stampReleaseRefusal(7001, REFUSAL);

        await expectStored([decoy]);
      });

      it('writes the wanted row when a row under another conversion id is stored before it, and leaves that row as it was', async () => {
        const decoy = decoyConv(2);
        const wanted = conv(1);
        await h.storeConversions([decoy, wanted]);

        await h.port().stampReleaseRefusal(7001, REFUSAL);

        await expectStored([decoy, refused(wanted, REFUSAL)], [idOf(wanted)]);
      });

      it('writes one row when two carry the id, and leaves the other as it was', async () => {
        if (h.capabilities?.supportsDuplicateConversionId === false) return;
        const first = conv(1);
        const second = conv(1, { _id: hex(731), source: 'optimise' });
        await h.storeConversions([first, second]);

        await h.port().stampReleaseRefusal(7001, REFUSAL);

        const written = (await h.storedConversions())
          .filter(
            (stored) =>
              (stored.raw as Row | undefined)?.release_refused_at !== undefined,
          )
          .map((stored) => idText(stored._id) as string);
        expect(written).toHaveLength(1);
        await expectStored(
          [first, second].map((stored) =>
            idOf(stored) === written[0] ? refused(stored, REFUSAL) : stored,
          ),
          written,
        );
      });

      it('two refusals at once leave one of them whole, never a mix of the two, over fresh rounds', async () => {
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          const decoy = decoyConv(2);
          const wanted = conv(1);
          await h.storeConversions([decoy, wanted]);

          await Promise.all([
            h.port().stampReleaseRefusal(7001, OTHER_REFUSAL),
            h.port().stampReleaseRefusal(7001, REFUSAL),
          ]);

          const raw = (await storedRow(idOf(wanted))).raw as Row;
          const winner =
            raw.release_refused_reason === REFUSAL.reason
              ? REFUSAL
              : OTHER_REFUSAL;
          await expectStored([decoy, refused(wanted, winner)], [idOf(wanted)]);
        }
      });
    });

    describe('orderCompensation', () => {
      const KEYS = [ORDER_KEY];

      it("answers the id, as text, and the creation time of the member's compensation for the order, and no other field", async () => {
        const wanted = compensation(1);
        await h.storeCompensations([wanted]);

        expectCompensation(
          await h.port().orderCompensation(MEMBER, KEYS),
          wanted,
        );
      });

      it.each<Decoy>([
        ['of another member', { user_id: OTHER_MEMBER }, []],
        ['that is a debit', { type: 'debit' }, []],
        ['that is a credit of another kind', { reward_kind: 'bonus' }, []],
        ['that is a credit with no kind', {}, ['reward_kind']],
        ['that is a credit whose kind is null', { reward_kind: null }, []],
        [
          'for another order',
          { compensation_order: compensatedOrder(OTHER_ORDER_KEY) },
          [],
        ],
        ['with no order record', {}, ['compensation_order']],
        [
          'whose order record has no key',
          {
            compensation_order: row(compensatedOrder(ORDER_KEY), {}, [
              'order_number_key',
            ]),
          },
          [],
        ],
      ])(
        'leaves out a compensation %s, stored alone, and stored before the wanted one and older',
        async (_label, over, omit) => {
          await h.storeCompensations([
            compensation(9, { createdAt: day(10), ...over }, omit),
          ]);

          await expect(
            h.port().orderCompensation(MEMBER, KEYS),
          ).resolves.toBeNull();

          const wanted = compensation(1);
          await h.storeCompensations([wanted]);

          expectCompensation(
            await h.port().orderCompensation(MEMBER, KEYS),
            wanted,
          );
        },
      );

      it.each([ORDER_KEY, SECOND_ORDER_KEY])(
        'finds a compensation that only the key %s of the two asked for names',
        async (key) => {
          const wanted = compensation(1, {
            compensation_order: compensatedOrder(key),
          });
          await h.storeCompensations([wanted]);

          expectCompensation(
            await h
              .port()
              .orderCompensation(MEMBER, [ORDER_KEY, SECOND_ORDER_KEY]),
            wanted,
          );
        },
      );

      it('answers the oldest of the compensations for the orders asked for, whichever order each names, stored in neither time order', async () => {
        const middle = compensation(1, { createdAt: day(12) });
        const newest = compensation(2, { createdAt: day(13) });
        const oldest = compensation(3, {
          createdAt: day(11),
          compensation_order: compensatedOrder(SECOND_ORDER_KEY),
        });
        await h.storeCompensations([middle, newest, oldest]);

        expectCompensation(
          await h
            .port()
            .orderCompensation(MEMBER, [ORDER_KEY, SECOND_ORDER_KEY]),
          oldest,
        );
      });

      it.each<Decoy>([
        ['with no creation time', {}, ['createdAt']],
        ['whose creation time is null', { createdAt: null }, []],
      ])(
        'answers a compensation %s before one that has a time, and answers its time as stored',
        async (_label, over, omit) => {
          const dated = compensation(1, { createdAt: day(11) });
          const undated = compensation(2, over, omit);
          await h.storeCompensations([dated, undated]);

          expectCompensation(
            await h.port().orderCompensation(MEMBER, KEYS),
            undated,
          );
        },
      );

      it('answers a creation time stored as text as the text it is', async () => {
        const wanted = compensation(1, {
          createdAt: '2026-11-12T05:00:00.000Z',
        });
        await h.storeCompensations([wanted]);

        expectCompensation(
          await h.port().orderCompensation(MEMBER, KEYS),
          wanted,
        );
      });
    });

    describe('ownedManualOfferActivation', () => {
      const ask = (port: ConversionIngestPort, at: Date = RECEIPT_AT) =>
        port.ownedManualOfferActivation(hex(1201), MEMBER, PARTNER_ID, at);

      it('answers the whole stored receipt of the member for the partner offer while it is live', async () => {
        const wanted = receipt(1);
        await h.storeActivations([wanted]);

        expectStoredRow(await ask(h.port()), wanted);
      });

      it.each<Decoy>([
        ['of another member', { user_id: OTHER_MEMBER }, []],
        ['with no member', {}, ['user_id']],
        ['of the GoGoTrack source', { source: 'gototrack' }, []],
        ['with no source', {}, ['source']],
        ['whose source is null', { source: null }, []],
        [
          'for another partner offer',
          { provider_offer_id: OTHER_PARTNER_ID },
          [],
        ],
        ['with no partner offer', {}, ['provider_offer_id']],
        ['whose partner offer is null', { provider_offer_id: null }, []],
        [
          'that expired a millisecond before the time asked about',
          { expires_at: new Date(RECEIPT_AT.getTime() - 1) },
          [],
        ],
        [
          'that expires at the time asked about',
          { expires_at: RECEIPT_AT },
          [],
        ],
        ['with no expiry', {}, ['expires_at']],
        ['whose expiry is null', { expires_at: null }, []],
        [
          'whose expiry is text after the time asked about',
          { expires_at: '2026-11-20T05:00:00.000Z' },
          [],
        ],
      ])('leaves out a receipt under the id %s', async (_label, over, omit) => {
        await h.storeActivations([receipt(1, over, omit)]);

        await expect(ask(h.port())).resolves.toBeNull();
      });

      it('finds a receipt that expires a millisecond after the time asked about, and judges it at that time and no other', async () => {
        const wanted = receipt(1, {
          expires_at: new Date(RECEIPT_AT.getTime() + 1),
        });
        await h.storeActivations([wanted]);

        expectStoredRow(await ask(h.port()), wanted);
        await expect(
          ask(h.port(), new Date(RECEIPT_AT.getTime() + 1)),
        ).resolves.toBeNull();
      });

      it('leaves out a live receipt of the member under another id, stored alone, and stored before the wanted one', async () => {
        await h.storeActivations([receipt(9)]);

        await expect(ask(h.port())).resolves.toBeNull();

        const wanted = receipt(1);
        await h.storeActivations([wanted]);

        expectStoredRow(await ask(h.port()), wanted);
      });
    });

    describe('activationEvent', () => {
      it.each<[string, Row]>([
        ['a live manual-offer receipt', receipt(1)],
        ['an expired manual-offer receipt', receipt(1, { expires_at: day(2) })],
        ['a GoGoTrack activation', gototrackActivation(1)],
        [
          'an activation of another member',
          gototrackActivation(1, { user_id: OTHER_MEMBER }),
        ],
        [
          'an activation with no member',
          gototrackActivation(1, {}, ['user_id']),
        ],
        [
          'an activation with no source',
          gototrackActivation(1, {}, ['source']),
        ],
      ])(
        'answers %s as the whole stored row, whatever its member, source or expiry',
        async (_label, wanted) => {
          await h.storeActivations([wanted]);

          expectStoredRow(await h.port().activationEvent(hex(1201)), wanted);
        },
      );

      it('leaves out an activation under another id, stored alone, and stored before the wanted one', async () => {
        await h.storeActivations([gototrackActivation(9)]);

        await expect(h.port().activationEvent(hex(1201))).resolves.toBeNull();

        const wanted = gototrackActivation(1);
        await h.storeActivations([wanted]);

        expectStoredRow(await h.port().activationEvent(hex(1201)), wanted);
      });
    });

    describe('a member id that is not the text of a store id', () => {
      it.each<[string, (port: ConversionIngestPort) => Promise<unknown>]>([
        ['hasMint', (p) => p.hasMint('not-a-member-id', 'involve', DIRECT)],
        ['firstMint', (p) => p.firstMint('not-a-member-id', 'involve', DIRECT)],
        ['mintIds', (p) => p.mintIds('not-a-member-id', 'involve', [DIRECT])],
      ])('rejects from %s', async (_name, call) => {
        await h.storeLinks([link(1)]);

        await expectRejection(() => call(h.port()));
      });

      it('rejects from orderCompensation', async () => {
        await h.storeCompensations([compensation(1)]);

        await expectRejection(() =>
          h.port().orderCompensation('not-a-member-id', [ORDER_KEY]),
        );
      });
    });

    describe('an activation id that is not the text of a store id', () => {
      it.each<[string, (port: ConversionIngestPort) => Promise<unknown>]>([
        [
          'ownedManualOfferActivation',
          (p) =>
            p.ownedManualOfferActivation(
              'not-an-activation-id',
              MEMBER,
              PARTNER_ID,
              RECEIPT_AT,
            ),
        ],
        ['activationEvent', (p) => p.activationEvent('not-an-activation-id')],
      ])('rejects from %s', async (_name, call) => {
        await h.storeActivations([receipt(1)]);

        await expectRejection(() => call(h.port()));
      });
    });

    describe('the helper-wrapped writes and the legacy upsert (Part 9)', () => {
      const saved: Partial<Record<string, string>> = {};
      beforeEach(() => {
        for (const key of PART9_SWITCHES) {
          saved[key] = process.env[key];
          delete process.env[key];
        }
      });
      afterEach(() => {
        for (const key of PART9_SWITCHES) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      });

      /**
       * The stand-ins every rule may read, so that a rule handed the wrong
       * store answers differently: the catalogue, the Fee Structure (unless
       * `fee` is false), a brand-terms save older than every purchase (no
       * purchase below is covered by it), the two members, and another
       * member's take-back line.
       */
      const seedStandIns = async (
        options: { fee?: boolean } = {},
      ): Promise<void> => {
        await h.storeOffers(CATALOGUE);
        if (options.fee !== false) await h.storeFeeStructures([FEE_STRUCTURE]);
        await h.storeTermsVersions([
          {
            _id: hex(1401),
            scope: 'fee_structure',
            effective_from: new Date('2026-01-01T00:00:00.000Z'),
            before: { fee_percent: 1, global_max_cap: 1 },
          },
        ]);
        await h.storeMembers([{ _id: MEMBER }, { _id: OTHER_MEMBER }]);
        await h.storeCompensations([
          takeBackLine(9, hex(799), OTHER_MEMBER, {
            idempotency_key: takeBackKey(hex(799)),
          }),
        ]);
      };

      /**
       * The time field `field` of the stored row `id`: a date the write took
       * between `from` and now. The row is then compared with that value.
       */
      const writtenTime = async (
        id: string,
        field: string,
        from: number,
      ): Promise<Date> => {
        const at = (await storedRow(id))[field];
        expect(at).toBeInstanceOf(Date);
        expect((at as Date).getTime()).toBeGreaterThanOrEqual(from);
        expect((at as Date).getTime()).toBeLessThanOrEqual(Date.now());
        return at as Date;
      };

      describe('upsertLegacyConversion', () => {
        /** The one stored row whose `_id` none of `before` holds, after the write stored it. */
        const newRow = async (before: Row[]): Promise<Row> => {
          const known = before.map(idOf);
          const made = (await h.storedConversions()).filter(
            (stored) => !known.includes(idText(stored._id) as string),
          );
          expect(made).toHaveLength(1);
          return made[0];
        };

        /** The new row holds every field of `payload` with its value; any other field is one the payload does not name. */
        const expectHolds = (stored: Row, payload: Row): void => {
          for (const [key, value] of Object.entries(payload)) {
            expect(stored[key]).toEqual(value);
          }
        };

        it('stores a new row holding the whole payload when no row carries the id, and answers nothing', async () => {
          await expect(
            h.port().upsertLegacyConversion(7001, legacyPayload()),
          ).resolves.toBeUndefined();

          expectHolds(await newRow([]), legacyPayload());
        });

        it('sets every field of the payload on the row that carries the id, keeps every field it does not name, and makes no row', async () => {
          const wanted = conv(1, {
            locked_cashback: 40,
            terms_fee_percent: 20,
            partner_status: 'approved',
          });
          await h.storeConversions([wanted]);

          await h.port().upsertLegacyConversion(7001, legacyPayload());

          await expectStored(
            [{ ...wanted, ...legacyPayload() }],
            [idOf(wanted)],
          );
        });

        it('leaves a row under another conversion id as it was, stored alone: it stores a new row for the id', async () => {
          const decoy = decoyConv(2);
          await h.storeConversions([decoy]);

          await h.port().upsertLegacyConversion(7001, legacyPayload());

          const made = await newRow([decoy]);
          expectHolds(made, legacyPayload());
          await expectStored([decoy, made], [idText(made._id) as string]);
        });

        it('writes the row that carries the id when a row under another id is stored before it, and leaves that row as it was', async () => {
          const decoy = decoyConv(2);
          const wanted = conv(1);
          await h.storeConversions([decoy, wanted]);

          await h.port().upsertLegacyConversion(7001, legacyPayload());

          await expectStored(
            [decoy, { ...wanted, ...legacyPayload() }],
            [idOf(wanted)],
          );
        });

        it.each(ANY_SOURCE_ROWS)(
          'names the id alone: %s under the id is the row it writes',
          async (_label, over, omit) => {
            const wanted = conv(1, over, omit);
            await h.storeConversions([wanted]);

            await h.port().upsertLegacyConversion(7001, legacyPayload());

            await expectStored(
              [{ ...wanted, ...legacyPayload() }],
              [idOf(wanted)],
            );
          },
        );

        it('writes one row when two carry the id, and leaves the other as it was', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const first = conv(1);
          const second = conv(1, { _id: hex(731), source: null });
          await h.storeConversions([first, second]);

          await h.port().upsertLegacyConversion(7001, legacyPayload());

          const written = (await h.storedConversions())
            .filter((stored) => stored.offer_name === 'Legacy Shop')
            .map((stored) => idText(stored._id) as string);
          expect(written).toHaveLength(1);
          await expectStored(
            [first, second].map((stored) =>
              idOf(stored) === written[0]
                ? { ...stored, ...legacyPayload() }
                : stored,
            ),
            written,
          );
        });

        it('two writes at once of one stored id leave one payload whole on its row, over fresh rounds', async () => {
          for (let round = 0; round < 12; round += 1) {
            await h.reset();
            const decoy = decoyConv(2);
            const wanted = conv(1);
            await h.storeConversions([decoy, wanted]);

            await Promise.all([
              h.port().upsertLegacyConversion(7001, legacyPayload()),
              h.port().upsertLegacyConversion(7001, OTHER_LEGACY_PAYLOAD),
            ]);

            const stored = await storedRow(idOf(wanted));
            const won =
              stored.offer_name === 'Legacy Shop'
                ? legacyPayload()
                : OTHER_LEGACY_PAYLOAD;
            await expectStored([decoy, { ...wanted, ...won }], [idOf(wanted)]);
          }
        });

        it('rejects on a broken store', async () => {
          await expectRejection(() =>
            h.brokenPort().upsertLegacyConversion(7001, legacyPayload()),
          );
        });
      });

      describe('stampUpsizeSnapshot', () => {
        const MATCHED = {
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 80,
        };

        it('answers disabled with the cap not enforced, and reads and writes nothing: a broken store answers the same', async () => {
          await seedStandIns();
          const wanted = purchase(1);
          await h.storeConversions([wanted]);

          await expect(
            h.port().stampUpsizeSnapshot(involveNotice(1), null),
          ).resolves.toBe('disabled');
          await expect(
            h.brokenPort().stampUpsizeSnapshot(involveNotice(1), null),
          ).resolves.toBe('disabled');

          await expectStored([wanted]);
        });

        it('saves the decision on an Involve purchase in the upsize window, once', async () => {
          await seedStandIns();
          const wanted = purchase(1);
          await h.storeConversions([wanted]);
          const from = Date.now();

          await expect(
            h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
          ).resolves.toBe('stamped');

          const at = await writtenTime(
            idOf(wanted),
            'upsize_snapshot_at',
            from,
          );
          const decided = { ...wanted, ...MATCHED, upsize_snapshot_at: at };
          await expectStored([decided], [idOf(wanted)]);
          const afterFirst = await storedRow(idOf(wanted));

          await expect(
            h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
          ).resolves.toBe('already_decided');
          await expectStored([afterFirst]);
        });

        it('saves "outside the window" on a purchase bought after the window, with no cap', async () => {
          await seedStandIns();
          const wanted = purchase(1, { datetime_conversion: day(5) });
          await h.storeConversions([wanted]);
          const from = Date.now();

          await expect(
            h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
          ).resolves.toBe('stamped');

          const at = await writtenTime(
            idOf(wanted),
            'upsize_snapshot_at',
            from,
          );
          await expectStored(
            [
              {
                ...wanted,
                upsize_window_matched: false,
                upsize_snapshot_at: at,
              },
            ],
            [idOf(wanted)],
          );
        });

        it('saves the cap of the Optimise catalogue row on an Optimise purchase found by its address', async () => {
          await seedStandIns();
          const wanted = networkPurchase(1);
          await h.storeConversions([wanted]);
          const from = Date.now();

          await expect(
            h.port().stampUpsizeSnapshot(networkNotice(1), ENFORCE_FROM),
          ).resolves.toBe('stamped');

          const at = await writtenTime(
            idOf(wanted),
            'upsize_snapshot_at',
            from,
          );
          await expectStored(
            [
              {
                ...wanted,
                upsize_window_matched: true,
                upsize_max_cap_snapshot: 70,
                upsize_snapshot_at: at,
              },
            ],
            [idOf(wanted)],
          );
        });

        it.each<[string, Row | null, string]>([
          ['no row', null, 'missing'],
          [
            'a row that holds a decision',
            purchase(1, { upsize_window_matched: false }),
            'already_decided',
          ],
          ['a manual-link purchase', conv(1), 'manual'],
          [
            'a purchase whose offer is in no catalogue row',
            purchase(1, { offer_id: 99, catalog_offer_id: 99 }),
            'offer_missing',
          ],
        ])(
          'answers for %s with nothing written',
          async (_label, stored, outcome) => {
            await seedStandIns();
            const rows = stored ? [stored] : [];
            await h.storeConversions(rows);

            await expect(
              h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
            ).resolves.toBe(outcome);

            await expectStored(rows);
          },
        );

        it('answers missing for a row under another conversion id stored alone, and leaves it as it was', async () => {
          await seedStandIns();
          const decoy = purchase(2);
          await h.storeConversions([decoy]);

          await expect(
            h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
          ).resolves.toBe('missing');

          await expectStored([decoy]);
        });

        it('stamps the wanted row when a row under another conversion id is stored before it', async () => {
          await seedStandIns();
          const decoy = purchase(2);
          const wanted = purchase(1);
          await h.storeConversions([decoy, wanted]);
          const from = Date.now();

          await h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM);

          const at = await writtenTime(
            idOf(wanted),
            'upsize_snapshot_at',
            from,
          );
          await expectStored(
            [decoy, { ...wanted, ...MATCHED, upsize_snapshot_at: at }],
            [idOf(wanted)],
          );
        });

        it.each(NETWORK_ADDRESS_DECOYS)(
          'for an Optimise payload, answers missing for %s stored alone, and stamps the wanted row when it is stored before it',
          async (_label, over, omit) => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            await seedStandIns();
            const decoy = networkPurchase(1, { _id: hex(761), ...over }, omit);
            await h.storeConversions([decoy]);
            await expect(
              h.port().stampUpsizeSnapshot(networkNotice(1), ENFORCE_FROM),
            ).resolves.toBe('missing');
            await expectStored([decoy]);

            const wanted = networkPurchase(1);
            await h.storeConversions([wanted]);
            const from = Date.now();
            await expect(
              h.port().stampUpsizeSnapshot(networkNotice(1), ENFORCE_FROM),
            ).resolves.toBe('stamped');
            const at = await writtenTime(
              idOf(wanted),
              'upsize_snapshot_at',
              from,
            );
            await expectStored(
              [
                decoy,
                {
                  ...wanted,
                  upsize_window_matched: true,
                  upsize_max_cap_snapshot: 70,
                  upsize_snapshot_at: at,
                },
              ],
              [idOf(wanted)],
            );
          },
        );

        it('two stamps at once save one decision, over fresh rounds', async () => {
          for (let round = 0; round < 8; round += 1) {
            await h.reset();
            await seedStandIns();
            const decoy = purchase(2);
            const wanted = purchase(1);
            await h.storeConversions([decoy, wanted]);

            const outcomes = await Promise.all([
              h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
              h.port().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
            ]);

            expect([...outcomes].sort()).toEqual([
              'already_decided',
              'stamped',
            ]);
            const at = (await storedRow(idOf(wanted))).upsize_snapshot_at;
            await expectStored(
              [decoy, { ...wanted, ...MATCHED, upsize_snapshot_at: at }],
              [idOf(wanted)],
            );
          }
        });

        it('rejects on a broken store with the cap enforced', async () => {
          await expectRejection(() =>
            h.brokenPort().stampUpsizeSnapshot(involveNotice(1), ENFORCE_FROM),
          );
        });
      });

      describe('stampPurchaseTerms', () => {
        /** The live terms of an Involve purchase of offer 10: the Fee Structure's 20%, the offer's cap of 50 and its rate of 8%. */
        const LIVE_TERMS = {
          terms_fee_percent: 20,
          terms_max_cap: 50,
          terms_member_rate: 8,
        };
        const noWarning = (message: string): void => {
          throw new Error(`unexpected warning: ${message}`);
        };

        it('saves the live terms on a new Involve purchase, once', async () => {
          await seedStandIns();
          const wanted = purchase(1);
          await h.storeConversions([wanted]);
          const from = Date.now();

          await expect(
            h
              .port()
              .stampPurchaseTerms(
                involveNotice(1),
                FIRST_STORED_FROM,
                noWarning,
              ),
          ).resolves.toBe('stamped');

          const at = await writtenTime(idOf(wanted), 'terms_snapshot_at', from);
          await expectStored(
            [{ ...wanted, ...LIVE_TERMS, terms_snapshot_at: at }],
            [idOf(wanted)],
          );
          const afterFirst = await storedRow(idOf(wanted));
          await expect(
            h
              .port()
              .stampPurchaseTerms(
                involveNotice(1),
                FIRST_STORED_FROM,
                noWarning,
              ),
          ).resolves.toBe('already_decided');
          await expectStored([afterFirst]);
        });

        it('saves the terms of the Optimise catalogue row on an Optimise purchase found by its address', async () => {
          await seedStandIns();
          const wanted = networkPurchase(1);
          await h.storeConversions([wanted]);
          const from = Date.now();

          await expect(
            h
              .port()
              .stampPurchaseTerms(
                networkNotice(1),
                FIRST_STORED_FROM,
                noWarning,
              ),
          ).resolves.toBe('stamped');

          const at = await writtenTime(idOf(wanted), 'terms_snapshot_at', from);
          await expectStored(
            [
              {
                ...wanted,
                terms_fee_percent: 20,
                terms_max_cap: 40,
                terms_member_rate: 3,
                terms_snapshot_at: at,
              },
            ],
            [idOf(wanted)],
          );
        });

        it.each<[string, Row | null, { fee?: boolean }, string]>([
          ['no row', null, {}, 'missing'],
          [
            'a row with saved terms',
            purchase(1, { terms_fee_percent: 15 }),
            {},
            'already_decided',
          ],
          [
            'a row first stored before the ingest started',
            purchase(1, { createdAt: new Date('2026-10-31T05:00:00.000Z') }),
            {},
            'not_new',
          ],
          [
            'a payout GoGoCash minted',
            purchase(1, { quest_synthetic_reward: true }),
            {},
            'fee_exempt',
          ],
          [
            'a store with no Fee Structure',
            purchase(1),
            { fee: false },
            'fee_missing',
          ],
          [
            'a purchase whose offer is in no catalogue row',
            purchase(1, { offer_id: 99, catalog_offer_id: 99 }),
            {},
            'offer_missing',
          ],
          [
            'a manual purchase whose click-time currency is not the claimed one',
            conv(1),
            {},
            'cap_unresolved',
          ],
        ])(
          'answers for %s with nothing written',
          async (_label, stored, options, outcome) => {
            await seedStandIns(options);
            const rows = stored ? [stored] : [];
            await h.storeConversions(rows);

            await expect(
              h
                .port()
                .stampPurchaseTerms(
                  involveNotice(1),
                  FIRST_STORED_FROM,
                  noWarning,
                ),
            ).resolves.toBe(outcome);

            await expectStored(rows);
          },
        );

        it('saves the terms the first brand-terms saves after the purchase replaced, while the history covers it', async () => {
          await seedStandIns();
          process.env.BRAND_TERMS_HISTORY_FROM = '2026-11-01T00:00:00.000Z';
          await h.storeTermsVersions([
            // Stored first and later than the save the purchase reads, so a
            // read that lost its sort would answer it.
            {
              _id: hex(1402),
              scope: 'fee_structure',
              effective_from: day(4),
              before: { fee_percent: 12, global_max_cap: 90 },
            },
            {
              _id: hex(1403),
              scope: 'fee_structure',
              effective_from: day(3),
              before: { fee_percent: 15, global_max_cap: 80 },
            },
            // A save that took effect before the purchase is not read.
            {
              _id: hex(1404),
              scope: 'offer',
              offer_source: 'involve',
              offer_id: 10,
              effective_from: day(1),
              before: { max_cap: 10, member_rate: 1 },
            },
            // A save of another offer, and of another source, is not read.
            {
              _id: hex(1405),
              scope: 'offer',
              offer_source: 'involve',
              offer_id: 11,
              effective_from: day(3),
              before: { max_cap: 11, member_rate: 2 },
            },
            {
              _id: hex(1406),
              scope: 'offer',
              offer_source: 'optimise',
              offer_id: 10,
              effective_from: day(3),
              before: { max_cap: 12, member_rate: 3 },
            },
            {
              _id: hex(1407),
              scope: 'offer',
              offer_source: 'involve',
              offer_id: 10,
              effective_from: day(3),
              before: { max_cap: 30, member_rate: 6 },
            },
          ]);
          const wanted = purchase(1);
          await h.storeConversions([wanted]);
          const from = Date.now();

          await expect(
            h
              .port()
              .stampPurchaseTerms(
                involveNotice(1),
                FIRST_STORED_FROM,
                noWarning,
              ),
          ).resolves.toBe('stamped');

          const at = await writtenTime(idOf(wanted), 'terms_snapshot_at', from);
          await expectStored(
            [
              {
                ...wanted,
                terms_fee_percent: 15,
                terms_max_cap: 30,
                terms_member_rate: 6,
                terms_snapshot_at: at,
              },
            ],
            [idOf(wanted)],
          );
        });

        it('reports a history read that fails once through the warning it is handed, and saves the live terms', async () => {
          await seedStandIns();
          process.env.BRAND_TERMS_HISTORY_FROM = '2026-11-01T00:00:00.000Z';
          const wanted = purchase(1);
          await h.storeConversions([wanted]);
          const warnings: string[] = [];
          const from = Date.now();

          await expect(
            h
              .portWithFailingTermsHistory()
              .stampPurchaseTerms(involveNotice(1), FIRST_STORED_FROM, (m) =>
                warnings.push(m),
              ),
          ).resolves.toBe('stamped');

          expect(warnings).toHaveLength(1);
          expect(warnings[0]).toMatch(
            new RegExp(
              `^purchase_terms_history_read_failed row=${idOf(wanted)} reason=\\w+$`,
            ),
          );
          const at = await writtenTime(idOf(wanted), 'terms_snapshot_at', from);
          await expectStored(
            [{ ...wanted, ...LIVE_TERMS, terms_snapshot_at: at }],
            [idOf(wanted)],
          );
        });

        it('stamps the wanted row when a row under another conversion id is stored before it, and answers missing for that row stored alone', async () => {
          await seedStandIns();
          const decoy = purchase(2);
          await h.storeConversions([decoy]);
          await expect(
            h
              .port()
              .stampPurchaseTerms(
                involveNotice(1),
                FIRST_STORED_FROM,
                noWarning,
              ),
          ).resolves.toBe('missing');
          await expectStored([decoy]);

          const wanted = purchase(1);
          await h.storeConversions([wanted]);
          const from = Date.now();
          await h
            .port()
            .stampPurchaseTerms(involveNotice(1), FIRST_STORED_FROM, noWarning);
          const at = await writtenTime(idOf(wanted), 'terms_snapshot_at', from);
          await expectStored(
            [decoy, { ...wanted, ...LIVE_TERMS, terms_snapshot_at: at }],
            [idOf(wanted)],
          );
        });

        it.each(NETWORK_ADDRESS_DECOYS)(
          'for an Optimise payload, answers missing for %s stored alone, and stamps the wanted row when it is stored before it',
          async (_label, over, omit) => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            await seedStandIns();
            const decoy = networkPurchase(1, { _id: hex(762), ...over }, omit);
            await h.storeConversions([decoy]);
            await expect(
              h
                .port()
                .stampPurchaseTerms(
                  networkNotice(1),
                  FIRST_STORED_FROM,
                  noWarning,
                ),
            ).resolves.toBe('missing');
            await expectStored([decoy]);

            const wanted = networkPurchase(1);
            await h.storeConversions([wanted]);
            await expect(
              h
                .port()
                .stampPurchaseTerms(
                  networkNotice(1),
                  FIRST_STORED_FROM,
                  noWarning,
                ),
            ).resolves.toBe('stamped');
            expect((await storedRow(idOf(decoy))).terms_fee_percent).toBe(
              decoy.terms_fee_percent,
            );
            expect((await storedRow(idOf(wanted))).terms_fee_percent).toBe(20);
          },
        );

        it('two stamps at once save one set of terms, over fresh rounds', async () => {
          for (let round = 0; round < 8; round += 1) {
            await h.reset();
            await seedStandIns();
            const wanted = purchase(1);
            await h.storeConversions([wanted]);

            const outcomes = await Promise.all([
              h
                .port()
                .stampPurchaseTerms(
                  involveNotice(1),
                  FIRST_STORED_FROM,
                  noWarning,
                ),
              h
                .port()
                .stampPurchaseTerms(
                  involveNotice(1),
                  FIRST_STORED_FROM,
                  noWarning,
                ),
            ]);

            expect([...outcomes].sort()).toEqual([
              'already_decided',
              'stamped',
            ]);
            const at = (await storedRow(idOf(wanted))).terms_snapshot_at;
            await expectStored(
              [{ ...wanted, ...LIVE_TERMS, terms_snapshot_at: at }],
              [idOf(wanted)],
            );
          }
        });

        it('rejects on a broken store', async () => {
          await expectRejection(() =>
            h
              .brokenPort()
              .stampPurchaseTerms(
                involveNotice(1),
                FIRST_STORED_FROM,
                noWarning,
              ),
          );
        });
      });

      describe('stampProviderShop', () => {
        it('sets the shop on the Involve row of the order and leaves its last-written time as it was', async () => {
          const wanted = conv(1);
          await h.storeConversions([wanted]);

          await expect(h.port().stampProviderShop(shopNotice())).resolves.toBe(
            'stamped',
          );

          await expectStored([{ ...wanted, ...SHOP_FIELDS }]);
        });

        it('a replay of the same payload answers already_set and leaves the row exactly as the first stamp left it (#6398 Part 10a)', async () => {
          const wanted = conv(1);
          await h.storeConversions([wanted]);
          await expect(h.port().stampProviderShop(shopNotice())).resolves.toBe(
            'stamped',
          );
          const first = await storedRow(idOf(wanted));

          await expect(h.port().stampProviderShop(shopNotice())).resolves.toBe(
            'already_set',
          );

          await expectStored([first]);
        });

        it.each<[string, Row]>([
          [
            'a payload of another programme',
            shopNotice({ offer_id: 10, merchant_id: 77 }),
          ],
          ['a payload of another network', shopNotice({ source: 'optimise' })],
          [
            'a payload whose shop does not read',
            shopNotice({ adv_sub5: 'not a shop' }),
          ],
          [
            'a payload with no conversion id',
            shopNotice({ conversion_id: null }),
          ],
        ])(
          'answers skipped for %s, reading and writing nothing: a broken store answers the same',
          async (_label, notice) => {
            const wanted = conv(1);
            await h.storeConversions([wanted]);

            await expect(h.port().stampProviderShop(notice)).resolves.toBe(
              'skipped',
            );
            await expect(
              h.brokenPort().stampProviderShop(notice),
            ).resolves.toBe('skipped');

            await expectStored([wanted]);
          },
        );

        const DECOYS: Decoy[] = [
          ['a row under another conversion id', { conversion_id: 7002 }, []],
          ...SIBLING_NETWORK_DECOYS,
          ['a row that holds a shop already', { provider_shop_id: '555' }, []],
        ];
        const BRANCHES: Decoy[] = [
          ...INVOLVE_ROW_BRANCHES,
          ['a row whose shop is null', { provider_shop_id: null }, []],
        ];

        it.each(DECOYS)(
          'answers already_set and leaves %s as it was: it meets every other condition',
          async (_label, over, omit) => {
            const decoy = decoyConv(1, over, omit);
            await h.storeConversions([decoy]);

            await expect(
              h.port().stampProviderShop(shopNotice()),
            ).resolves.toBe('already_set');

            await expectStored([decoy]);
          },
        );

        it.each(BRANCHES)('writes %s', async (_label, over, omit) => {
          const wanted = conv(1, over, omit);
          await h.storeConversions([wanted]);

          await expect(h.port().stampProviderShop(shopNotice())).resolves.toBe(
            'stamped',
          );

          await expectStored([{ ...wanted, ...SHOP_FIELDS }]);
        });

        it('writes the wanted row when a decoy of each kind is stored before it, and leaves every decoy as it was', async () => {
          if (h.capabilities?.supportsDuplicateConversionId === false) return;
          const decoys = DECOYS.map(([, over, omit], i) =>
            decoyConv(1, { _id: hex(770 + i), ...over }, omit),
          );
          const wanted = conv(1);
          await h.storeConversions([...decoys, wanted]);

          await expect(h.port().stampProviderShop(shopNotice())).resolves.toBe(
            'stamped',
          );

          await expectStored([...decoys, { ...wanted, ...SHOP_FIELDS }]);
        });

        it('two stamps at once write the shop once, over fresh rounds', async () => {
          for (let round = 0; round < 12; round += 1) {
            await h.reset();
            const decoy = decoyConv(2);
            const wanted = conv(1);
            await h.storeConversions([decoy, wanted]);

            const outcomes = await Promise.all([
              h.port().stampProviderShop(shopNotice()),
              h.port().stampProviderShop(
                shopNotice({
                  adv_sub5: '987654321|mall|ordered_in_different_shop',
                }),
              ),
            ]);

            expect([...outcomes].sort()).toEqual(['already_set', 'stamped']);
            const shop = (await storedRow(idOf(wanted))).provider_shop_id;
            const fields =
              shop === '123456789'
                ? SHOP_FIELDS
                : {
                    provider_shop_id: '987654321',
                    provider_shop_type: 'MALL',
                    provider_same_shop: false,
                  };
            await expectStored([decoy, { ...wanted, ...fields }]);
          }
        });

        it('rejects on a broken store for a payload it would stamp', async () => {
          await expectRejection(() =>
            h.brokenPort().stampProviderShop(shopNotice()),
          );
        });
      });

      describe('lockConfirmedCashback', () => {
        const LOCKED = { locked_cashback: 50, locked_payout: 100 };

        it('does nothing while CASHBACK_LOCK_ENABLED is not 1: no read, no write, no line, a broken store included', async () => {
          await seedStandIns();
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);
          for (const value of [undefined, '0', 'true', ' 1 ']) {
            if (value === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
            else process.env.CASHBACK_LOCK_ENABLED = value;
            const logger = lockLogger();

            await h
              .port()
              .lockConfirmedCashback(
                involveNotice(1),
                'after_write',
                logger,
                false,
              );
            await h
              .brokenPort()
              .lockConfirmedCashback(
                involveNotice(1),
                'before_write',
                logger,
                true,
              );

            expect(logger.lines).toEqual([]);
            await expectStored([wanted]);
          }
        });

        it.each([
          'before_write',
          'after_write',
          'after_release',
          'after_claim_attach',
        ] as const)(
          'locks a Confirmed order at its member cashback at stage %s, and says so at log level',
          async (stage) => {
            process.env.CASHBACK_LOCK_ENABLED = '1';
            await seedStandIns();
            const wanted = confirmedOrder(1);
            await h.storeConversions([wanted]);
            const logger = lockLogger();
            const from = Date.now();

            await expect(
              h
                .port()
                .lockConfirmedCashback(involveNotice(1), stage, logger, false),
            ).resolves.toBeUndefined();

            const at = await writtenTime(idOf(wanted), 'locked_at', from);
            await expectStored(
              [{ ...wanted, ...LOCKED, locked_at: at }],
              [idOf(wanted)],
            );
            expect(logger.lines).toEqual([
              ['log', `cashback_locked conversion_id=7001 stage=${stage}`],
            ]);
          },
        );

        it('locks an Optimise order found by its address', async () => {
          process.env.CASHBACK_LOCK_ENABLED = '1';
          await seedStandIns();
          const wanted = confirmedOrder(1, {
            source: 'optimise',
            provider_account: 'acct-a',
            provider_conversion_id: 'OPT-1',
          });
          await h.storeConversions([wanted]);
          const logger = lockLogger();
          const from = Date.now();

          await h
            .port()
            .lockConfirmedCashback(
              networkNotice(1),
              'after_write',
              logger,
              false,
            );

          const at = await writtenTime(idOf(wanted), 'locked_at', from);
          await expectStored(
            [{ ...wanted, ...LOCKED, locked_at: at }],
            [idOf(wanted)],
          );
        });

        it('locks an order whose saved cap is Off at the Fee Structure limit', async () => {
          process.env.CASHBACK_LOCK_ENABLED = '1';
          await seedStandIns({ fee: false });
          await h.storeFeeStructures([{ ...FEE_STRUCTURE, max_cap: 30 }]);
          const wanted = confirmedOrder(1, { terms_max_cap: 0 });
          await h.storeConversions([wanted]);
          const logger = lockLogger();
          const from = Date.now();

          await h
            .port()
            .lockConfirmedCashback(
              involveNotice(1),
              'after_write',
              logger,
              false,
            );

          const at = await writtenTime(idOf(wanted), 'locked_at', from);
          await expectStored(
            [
              {
                ...wanted,
                locked_cashback: 30,
                locked_payout: 100,
                locked_at: at,
              },
            ],
            [idOf(wanted)],
          );
        });

        it.each<[string, Row | null, { fee?: boolean }, [string, string][]]>([
          ['no row', null, {}, []],
          [
            'a pending order',
            confirmedOrder(1, { conversion_status: 'pending' }),
            {},
            [],
          ],
          [
            'a rejected order',
            confirmedOrder(1, { conversion_status: 'rejected' }),
            {},
            [],
          ],
          [
            'an order locked already',
            confirmedOrder(1, { locked_cashback: 12 }),
            {},
            [],
          ],
          [
            'an order with no saved terms',
            confirmedOrder(1, {}, ['terms_fee_percent', 'terms_max_cap']),
            {},
            [],
          ],
          [
            'an order whose payout is 0',
            confirmedOrder(1, { payout: 0 }),
            {},
            [
              [
                'log',
                'cashback_not_locked conversion_id=7001 stage=after_write reason=payout_zero',
              ],
            ],
          ],
          [
            'an order whose payout does not read as an amount',
            confirmedOrder(1, { payout: 'unreadable' }),
            {},
            [
              [
                'warn',
                'cashback_not_locked conversion_id=7001 stage=after_write reason=payout_unreadable',
              ],
            ],
          ],
          [
            'an order whose saved cap is Off with no Fee Structure',
            confirmedOrder(1, { terms_max_cap: 0 }),
            { fee: false },
            [
              [
                'warn',
                'cashback_not_locked conversion_id=7001 stage=after_write reason=fee_limit_unreadable',
              ],
            ],
          ],
        ])('locks nothing for %s', async (_label, stored, options, lines) => {
          process.env.CASHBACK_LOCK_ENABLED = '1';
          await seedStandIns(options);
          const rows = stored ? [stored] : [];
          await h.storeConversions(rows);
          const logger = lockLogger();

          await h
            .port()
            .lockConfirmedCashback(
              involveNotice(1),
              'after_write',
              logger,
              false,
            );

          await expectStored(rows);
          expect(logger.lines).toEqual(lines);
        });

        it('locks the wanted order when an order under another conversion id is stored before it, and nothing for that order stored alone', async () => {
          process.env.CASHBACK_LOCK_ENABLED = '1';
          await seedStandIns();
          const decoy = confirmedOrder(2);
          await h.storeConversions([decoy]);
          const quiet = lockLogger();
          await h
            .port()
            .lockConfirmedCashback(
              involveNotice(1),
              'after_write',
              quiet,
              false,
            );
          await expectStored([decoy]);
          expect(quiet.lines).toEqual([]);

          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);
          const from = Date.now();
          await h
            .port()
            .lockConfirmedCashback(
              involveNotice(1),
              'after_write',
              lockLogger(),
              false,
            );
          const at = await writtenTime(idOf(wanted), 'locked_at', from);
          await expectStored(
            [decoy, { ...wanted, ...LOCKED, locked_at: at }],
            [idOf(wanted)],
          );
        });

        it.each(NETWORK_ADDRESS_DECOYS)(
          'for an Optimise payload, locks nothing for %s stored alone, and locks the wanted order when it is stored before it',
          async (_label, over, omit) => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            process.env.CASHBACK_LOCK_ENABLED = '1';
            await seedStandIns();
            const address = {
              source: 'optimise',
              provider_account: 'acct-a',
              provider_conversion_id: 'OPT-1',
            };
            const decoy = confirmedOrder(
              1,
              { _id: hex(763), ...address, ...over },
              omit,
            );
            await h.storeConversions([decoy]);
            await h
              .port()
              .lockConfirmedCashback(
                networkNotice(1),
                'after_write',
                lockLogger(),
                false,
              );
            await expectStored([decoy]);

            const wanted = confirmedOrder(1, address);
            await h.storeConversions([wanted]);
            const from = Date.now();
            await h
              .port()
              .lockConfirmedCashback(
                networkNotice(1),
                'after_write',
                lockLogger(),
                false,
              );
            const at = await writtenTime(idOf(wanted), 'locked_at', from);
            await expectStored(
              [decoy, { ...wanted, ...LOCKED, locked_at: at }],
              [idOf(wanted)],
            );
          },
        );

        it('two locks at once lock the order once, and only one says it locked, over fresh rounds', async () => {
          process.env.CASHBACK_LOCK_ENABLED = '1';
          for (let round = 0; round < 8; round += 1) {
            await h.reset();
            await seedStandIns();
            const wanted = confirmedOrder(1);
            await h.storeConversions([wanted]);
            const first = lockLogger();
            const second = lockLogger();

            await Promise.all([
              h
                .port()
                .lockConfirmedCashback(
                  involveNotice(1),
                  'after_write',
                  first,
                  false,
                ),
              h
                .port()
                .lockConfirmedCashback(
                  involveNotice(1),
                  'after_write',
                  second,
                  false,
                ),
            ]);

            const lines = [...first.lines, ...second.lines];
            expect(lines).toContainEqual([
              'log',
              'cashback_locked conversion_id=7001 stage=after_write',
            ]);
            for (const line of lines) {
              expect([
                ['log', 'cashback_locked conversion_id=7001 stage=after_write'],
                [
                  'warn',
                  'cashback_not_locked conversion_id=7001 stage=after_write reason=raced',
                ],
              ]).toContainEqual(line);
            }
            expect(
              lines.filter(([, text]) => text.startsWith('cashback_locked')),
            ).toHaveLength(1);
            const at = (await storedRow(idOf(wanted))).locked_at;
            await expectStored(
              [{ ...wanted, ...LOCKED, locked_at: at }],
              [idOf(wanted)],
            );
          }
        });

        it('swallows a store failure and warns it on the logger it is handed, unless told to let it escape', async () => {
          process.env.CASHBACK_LOCK_ENABLED = '1';
          const open = lockLogger();
          await expect(
            h
              .brokenPort()
              .lockConfirmedCashback(
                involveNotice(1),
                'after_write',
                open,
                false,
              ),
          ).resolves.toBeUndefined();
          expect(open.lines).toHaveLength(1);
          expect(open.lines[0][0]).toBe('warn');
          expect(open.lines[0][1]).toMatch(
            /^cashback_lock_failed conversion_id=7001 stage=after_write reason=\w+$/,
          );

          const closed = lockLogger();
          await expectRejection(() =>
            h
              .brokenPort()
              .lockConfirmedCashback(
                involveNotice(1),
                'before_write',
                closed,
                true,
              ),
          );
          expect(closed.lines).toEqual([]);
        });
      });

      describe('applyPartnerReversal', () => {
        /** The stored lines whose `partner_reversal.kind` is `kind`. */
        const linesOf = async (kind: string): Promise<Row[]> =>
          (await h.storedAdjustments()).filter(
            (line) => (line.partner_reversal as Row | undefined)?.kind === kind,
          );

        /**
         * The one take-back or restore line, checked by the fields the rule
         * writes; `source` is the network of the order it was written for.
         */
        const expectLine = (
          line: Row,
          kind: 'take_back' | 'restore',
          member: string,
          orderId: string,
          source = 'involve',
        ): void => {
          expect(idText(line.user_id)).toBe(member);
          expect(line).toMatchObject({
            type: kind === 'take_back' ? 'debit' : 'credit',
            amount: 50,
            currency: 'THB',
            idempotency_key: `partner-reversal:${orderId}:1:${kind}`,
            admin_id: 'system:partner-reversal',
            admin_name: 'Partner notice (automatic)',
            reason:
              kind === 'take_back'
                ? 'Synthetic Shop notice: Order was cancelled or returned'
                : 'Synthetic Shop notice: confirmed again',
          });
          const reversal = line.partner_reversal as Row;
          expect(idText(reversal.conversion_object_id)).toBe(orderId);
          expect(reversal).toMatchObject({
            kind,
            conversion_id: '7001',
            source,
            episode: 1,
            brand: 'Synthetic Shop',
          });
        };

        /** The other member's line the stand-ins hold, as it was stored. */
        const otherLineUntouched = async (): Promise<void> => {
          const kept = (await h.storedAdjustments()).filter(
            (line) => idText(line.user_id) === OTHER_MEMBER,
          );
          expect(kept).toHaveLength(1);
          expect(idText(kept[0]._id)).toBe(hex(1509));
          expect(kept[0].amount).toBe(50);
        };

        /**
         * A take-back line of 45 THB on `holder` under the order `orderId`'s own
         * key. To the rule's line lookups (an account and a key) it differs from
         * the member's line in its account alone. Its amount is its own, so a
         * lookup that lost its member answers 45 when it finishes the take-back
         * from it, or counts it as the member's line and writes none.
         */
        const sameKeyLine = (orderId: string, holder: string): Row =>
          takeBackLine(2, orderId, holder, {
            idempotency_key: takeBackKey(orderId),
            amount: 45,
          });

        /** The `sameKeyLine` on `holder` under the order `orderId`'s key, as it was stored. */
        const sameKeyLineUntouched = async (
          holder: string,
          orderId: string,
        ): Promise<void> => {
          const kept = (await h.storedAdjustments()).filter(
            (line) => idText(line._id) === hex(1502),
          );
          expect(kept).toHaveLength(1);
          expect(idText(kept[0].user_id)).toBe(holder);
          expect(kept[0].idempotency_key).toBe(takeBackKey(orderId));
          expect(kept[0].amount).toBe(45);
        };

        it('turns a reversal of a Confirmed order into one take-back line on its member and opens the order, and answers it', async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          const otherOrder = confirmedOrder(9, {
            user_id: OTHER_MEMBER,
            aff_sub1: `user_id:${OTHER_MEMBER}`,
          });
          const wanted = confirmedOrder(1);
          await h.storeConversions([otherOrder, wanted]);
          const from = Date.now();

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'take_back_recorded',
            episode: 1,
            amount: 50,
            currency: 'THB',
          });

          const lines = await linesOf('take_back');
          const mine = lines.filter((line) => idText(line.user_id) === MEMBER);
          expect(mine).toHaveLength(1);
          expectLine(mine[0], 'take_back', MEMBER, idOf(wanted));
          expect((mine[0].partner_reversal as Row).partner_status).toBe(
            'rejected',
          );
          await otherLineUntouched();
          const at = await writtenTime(
            idOf(wanted),
            'partner_reversal_open_at',
            from,
          );
          await expectStored(
            [
              otherOrder,
              {
                ...wanted,
                partner_reversal_open_at: at,
                partner_reversal_count: 1,
              },
            ],
            [idOf(wanted)],
          );
        });

        it('writes the take-back line once: a second reversal answers the repeat and writes nothing', async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);
          await h
            .port()
            .applyPartnerReversal(reversalNotice('rejected'), POSTBACK);
          const afterFirst = await storedRow(idOf(wanted));

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), PULL),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'take_back_repeat',
            episode: 1,
          });

          expect(
            (await linesOf('take_back')).filter(
              (line) => idText(line.user_id) === MEMBER,
            ),
          ).toHaveLength(1);
          await expectStored([afterFirst]);
        });

        it('finishes a take-back whose line is stored under its key with no open marker: no second line, the marker opened, the stored amount answered', async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);
          await h.storeCompensations([
            takeBackLine(1, idOf(wanted), MEMBER, { amount: 45 }),
          ]);
          const from = Date.now();

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'take_back_recorded',
            episode: 1,
            amount: 45,
            currency: 'THB',
          });

          expect(
            (await linesOf('take_back')).filter(
              (line) => idText(line.user_id) === MEMBER,
            ),
          ).toHaveLength(1);
          const at = await writtenTime(
            idOf(wanted),
            'partner_reversal_open_at',
            from,
          );
          await expectStored(
            [
              {
                ...wanted,
                partner_reversal_open_at: at,
                partner_reversal_count: 1,
              },
            ],
            [idOf(wanted)],
          );
        });

        it("puts the line on the account the order's member was merged into", async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await h.storeOffers(CATALOGUE);
          await h.storeFeeStructures([FEE_STRUCTURE]);
          // The closed account is stored first, so a read that ignored the
          // pointer would land the line on it.
          await h.storeMembers([
            { _id: MEMBER, merged_into_user_id: KEPT_MEMBER },
            { _id: KEPT_MEMBER },
            { _id: OTHER_MEMBER },
          ]);
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toMatchObject({ outcome: 'take_back_recorded' });

          const lines = await linesOf('take_back');
          expect(lines).toHaveLength(1);
          expectLine(lines[0], 'take_back', KEPT_MEMBER, idOf(wanted));
        });

        it('restores an open take-back on an authoritative approval: one credit line, the marker cleared', async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          const wanted = confirmedOrder(1, {
            partner_reversal_open_at: day(9),
            partner_reversal_count: 1,
          });
          await h.storeConversions([wanted]);
          await h.storeCompensations([takeBackLine(1, idOf(wanted), MEMBER)]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('approved'), PULL),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'restored',
            episode: 1,
            amount: 50,
            currency: 'THB',
          });

          const restores = await linesOf('restore');
          expect(restores).toHaveLength(1);
          expectLine(restores[0], 'restore', MEMBER, idOf(wanted));
          await otherLineUntouched();
          await expectStored(
            [without(wanted, 'partner_reversal_open_at')],
            [idOf(wanted)],
          );
        });

        it("restores the wanted order when another order's take-back of the same episode is open and stored before it, and leaves that order open", async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          // Open at the same episode, so it meets every condition of the
          // marker close but the order's own id: a close that lost the id
          // would clear this order and leave the wanted one open.
          const decoy = confirmedOrder(2, {
            partner_reversal_open_at: day(9),
            partner_reversal_count: 1,
          });
          const wanted = confirmedOrder(1, {
            partner_reversal_open_at: day(9),
            partner_reversal_count: 1,
          });
          await h.storeConversions([decoy, wanted]);
          await h.storeCompensations([takeBackLine(1, idOf(wanted), MEMBER)]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('approved'), PULL),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'restored',
            episode: 1,
            amount: 50,
            currency: 'THB',
          });

          const restores = await linesOf('restore');
          expect(restores).toHaveLength(1);
          expectLine(restores[0], 'restore', MEMBER, idOf(wanted));
          await otherLineUntouched();
          await expectStored(
            [decoy, without(wanted, 'partner_reversal_open_at')],
            [idOf(wanted)],
          );
        });

        it.each<[string, Row, Row, PartnerReversalNotice, Row, number]>([
          [
            'an approval read by a postback, which is not authoritative',
            { partner_reversal_open_at: day(9), partner_reversal_count: 1 },
            reversalNotice('approved'),
            POSTBACK,
            {
              refuseNotice: false,
              outcome: 'restore_skipped',
              reason: 'not_authoritative',
              episode: 1,
            },
            1,
          ],
          [
            'an approval of an open take-back whose line is not stored',
            { partner_reversal_open_at: day(9), partner_reversal_count: 2 },
            reversalNotice('approved'),
            PULL,
            {
              refuseNotice: false,
              outcome: 'restore_skipped',
              reason: 'take_back_line_missing',
              episode: 2,
            },
            1,
          ],
          [
            'an approval of an order with no open take-back',
            {},
            reversalNotice('approved'),
            PULL,
            {
              refuseNotice: false,
              outcome: 'not_judged',
              reason: 'no_open_take_back',
            },
            1,
          ],
          [
            'a reversal of a pending order',
            { conversion_status: 'pending' },
            reversalNotice('rejected'),
            POSTBACK,
            { refuseNotice: false, outcome: 'not_confirmed' },
            1,
          ],
          [
            'a reversal of an order of another network under the id',
            { source: 'optimise' },
            reversalNotice('rejected'),
            POSTBACK,
            {
              refuseNotice: false,
              outcome: 'not_judged',
              reason: 'other_order',
            },
            1,
          ],
          [
            "a reversal of another member's order under the id",
            { user_id: OTHER_MEMBER, aff_sub1: `user_id:${OTHER_MEMBER}` },
            reversalNotice('rejected'),
            POSTBACK,
            {
              refuseNotice: false,
              outcome: 'not_judged',
              reason: 'other_order',
            },
            1,
          ],
          [
            'a pending notice',
            {},
            reversalNotice('pending'),
            POSTBACK,
            { refuseNotice: false, outcome: 'not_judged' },
            1,
          ],
          [
            'a reversal of an order whose payout GoGoCash minted',
            { quest_synthetic_reward: true },
            reversalNotice('rejected'),
            POSTBACK,
            {
              refuseNotice: false,
              outcome: 'not_judged',
              reason: 'minted_payout',
            },
            1,
          ],
          [
            'a reversal of an order waiting for an exchange rate',
            { ingest_fx_pending: true },
            reversalNotice('rejected'),
            POSTBACK,
            {
              refuseNotice: false,
              outcome: 'take_back_skipped',
              reason: 'fx_pending',
            },
            1,
          ],
          [
            'a reversal of an order in a currency the ledger does not hold',
            { currency: 'JPY' },
            reversalNotice('rejected'),
            POSTBACK,
            {
              refuseNotice: false,
              outcome: 'take_back_skipped',
              reason: 'currency_unsupported',
            },
            1,
          ],
        ])(
          'writes no line for %s, and answers it',
          async (_label, over, notice, read, verdict, adjustments) => {
            process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
            await seedStandIns();
            const wanted = confirmedOrder(1, over);
            await h.storeConversions([wanted]);

            await expect(
              h.port().applyPartnerReversal(notice, read),
            ).resolves.toEqual(verdict);

            expect(await h.storedAdjustments()).toHaveLength(adjustments);
            await otherLineUntouched();
            await expectStored([wanted]);
          },
        );

        it('answers a take-back it cannot price with no Fee Structure, and writes nothing', async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns({ fee: false });
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'take_back_skipped',
            reason: 'fee_unreadable',
          });

          await otherLineUntouched();
          expect(await h.storedAdjustments()).toHaveLength(1);
          await expectStored([wanted]);
        });

        it('answers not_stored when no row carries the id, and off for it with the switch off', async () => {
          await seedStandIns();
          const decoy = confirmedOrder(2);
          await h.storeConversions([decoy]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'off',
            reason: 'not_stored',
          });
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'not_judged',
            reason: 'not_stored',
          });

          expect(await h.storedAdjustments()).toHaveLength(1);
          await expectStored([decoy]);
        });

        it('with the switch off, writes no line for a reversal, still refuses one of an order with an open take-back, and reads nothing for an approval', async () => {
          await seedStandIns();
          const open = confirmedOrder(1, {
            partner_reversal_open_at: day(9),
            partner_reversal_count: 1,
          });
          const closed = confirmedOrder(2);
          await h.storeConversions([open, closed]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'take_back_repeat',
            episode: 1,
          });
          await expect(
            h
              .port()
              .applyPartnerReversal(
                reversalNotice('rejected', { conversion_id: 7002 }),
                POSTBACK,
              ),
          ).resolves.toEqual({ refuseNotice: false, outcome: 'off' });
          await expect(
            h
              .brokenPort()
              .applyPartnerReversal(reversalNotice('approved'), PULL),
          ).resolves.toEqual({ refuseNotice: false, outcome: 'off' });

          expect(await h.storedAdjustments()).toHaveLength(1);
          await expectStored([open, closed]);
        });

        it('refuses an operator write that would move an order with an open take-back off approved, and reads nothing for an operator approval', async () => {
          await seedStandIns();
          const wanted = confirmedOrder(1, {
            partner_reversal_open_at: day(9),
            partner_reversal_count: 1,
          });
          await h.storeConversions([wanted]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), OPERATOR),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'operator_refused',
            reason: 'open_take_back',
            episode: 1,
          });
          await expect(
            h
              .brokenPort()
              .applyPartnerReversal(reversalNotice('approved'), OPERATOR),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'not_judged',
            reason: 'operator_write',
          });

          expect(await h.storedAdjustments()).toHaveLength(1);
          await expectStored([wanted]);
        });

        it('lets an operator write through for an order with no open take-back', async () => {
          await seedStandIns();
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), OPERATOR),
          ).resolves.toEqual({
            refuseNotice: false,
            outcome: 'not_judged',
            reason: 'operator_write',
          });
          await expectStored([wanted]);
        });

        it('refuses an operator write for the wanted order with an open take-back when an order under another conversion id with none is stored before it, and leaves both as they were', async () => {
          await seedStandIns();
          // No open take-back: an operator read that lost the conversion id
          // would find this order first and let the write through.
          const decoy = confirmedOrder(2);
          const wanted = confirmedOrder(1, {
            partner_reversal_open_at: day(9),
            partner_reversal_count: 1,
          });
          await h.storeConversions([decoy, wanted]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), OPERATOR),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'operator_refused',
            reason: 'open_take_back',
            episode: 1,
          });

          expect(await h.storedAdjustments()).toHaveLength(1);
          await otherLineUntouched();
          await expectStored([decoy, wanted]);
        });

        it.each(NETWORK_ADDRESS_DECOYS)(
          'for an Optimise operator rejection, refuses the write for the wanted order with an open take-back when %s with none is stored before it',
          async (_label, over, omit) => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            await seedStandIns();
            const address = {
              source: 'optimise',
              provider_account: 'acct-a',
              provider_conversion_id: 'OPT-1',
            };
            // The same member's Confirmed order with no open take-back, at an
            // address that differs from the notice's in one part alone.
            const decoy = confirmedOrder(
              1,
              { _id: hex(763), ...address, ...over },
              omit,
            );
            const wanted = confirmedOrder(1, {
              ...address,
              partner_reversal_open_at: day(9),
              partner_reversal_count: 1,
            });
            await h.storeConversions([decoy, wanted]);

            await expect(
              h.port().applyPartnerReversal(
                networkNotice(1, {
                  aff_sub1: `user_id:${MEMBER}`,
                  conversion_status: 'rejected',
                  rejection_reason_type: 'cancelled_or_returned',
                }),
                OPERATOR,
              ),
            ).resolves.toEqual({
              refuseNotice: true,
              outcome: 'operator_refused',
              reason: 'open_take_back',
              episode: 1,
            });

            expect(await h.storedAdjustments()).toHaveLength(1);
            await otherLineUntouched();
            await expectStored([decoy, wanted]);
          },
        );

        it('judges the wanted order when an order under another conversion id is stored before it, and leaves that order as it was', async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          const decoy = confirmedOrder(2);
          const wanted = confirmedOrder(1);
          await h.storeConversions([decoy, wanted]);

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toMatchObject({ outcome: 'take_back_recorded' });

          expect((await storedRow(idOf(decoy))).partner_reversal_count).toBe(
            undefined,
          );
          expect((await storedRow(idOf(wanted))).partner_reversal_count).toBe(
            1,
          );
        });

        it.each(NETWORK_ADDRESS_DECOYS)(
          'for an Optimise rejection, judges no order for %s stored alone, and takes back the wanted order when it is stored before it',
          async (_label, over, omit) => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
            await seedStandIns();
            const address = {
              source: 'optimise',
              provider_account: 'acct-a',
              provider_conversion_id: 'OPT-1',
            };
            const notice = (): Row =>
              networkNotice(1, {
                aff_sub1: `user_id:${MEMBER}`,
                conversion_status: 'rejected',
                rejection_reason_type: 'cancelled_or_returned',
              });
            // The same member's Confirmed order, at an address that differs
            // from the notice's in one part alone.
            const decoy = confirmedOrder(
              1,
              { _id: hex(763), ...address, ...over },
              omit,
            );
            await h.storeConversions([decoy]);

            await expect(
              h.port().applyPartnerReversal(notice(), POSTBACK),
            ).resolves.toEqual({
              refuseNotice: false,
              outcome: 'not_judged',
              reason: 'not_stored',
            });
            expect(await h.storedAdjustments()).toHaveLength(1);
            await otherLineUntouched();
            await expectStored([decoy]);

            const wanted = confirmedOrder(1, address);
            await h.storeConversions([wanted]);
            const from = Date.now();

            await expect(
              h.port().applyPartnerReversal(notice(), POSTBACK),
            ).resolves.toEqual({
              refuseNotice: true,
              outcome: 'take_back_recorded',
              episode: 1,
              amount: 50,
              currency: 'THB',
            });

            const mine = (await linesOf('take_back')).filter(
              (line) => idText(line.user_id) === MEMBER,
            );
            expect(mine).toHaveLength(1);
            expectLine(mine[0], 'take_back', MEMBER, idOf(wanted), 'optimise');
            await otherLineUntouched();
            const at = await writtenTime(
              idOf(wanted),
              'partner_reversal_open_at',
              from,
            );
            await expectStored(
              [
                decoy,
                {
                  ...wanted,
                  partner_reversal_open_at: at,
                  partner_reversal_count: 1,
                },
              ],
              [idOf(wanted)],
            );
          },
        );

        it("writes the member's own line when another member's line under the order's key is stored first, and leaves that line as it was", async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await seedStandIns();
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);
          await h.storeCompensations([sameKeyLine(idOf(wanted), OTHER_MEMBER)]);
          const from = Date.now();

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'take_back_recorded',
            episode: 1,
            amount: 50,
            currency: 'THB',
          });

          const mine = (await linesOf('take_back')).filter(
            (line) => idText(line.user_id) === MEMBER,
          );
          expect(mine).toHaveLength(1);
          expectLine(mine[0], 'take_back', MEMBER, idOf(wanted));
          await sameKeyLineUntouched(OTHER_MEMBER, idOf(wanted));
          // The stand-ins' line, the decoy line and the member's new line.
          expect(await h.storedAdjustments()).toHaveLength(3);
          const at = await writtenTime(
            idOf(wanted),
            'partner_reversal_open_at',
            from,
          );
          await expectStored(
            [
              {
                ...wanted,
                partner_reversal_open_at: at,
                partner_reversal_count: 1,
              },
            ],
            [idOf(wanted)],
          );
        });

        it("writes the line once on the account the member was merged into when a third account's line under the order's key is stored first, and leaves that line as it was", async () => {
          process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
          await h.storeOffers(CATALOGUE);
          await h.storeFeeStructures([FEE_STRUCTURE]);
          await h.storeMembers([
            { _id: MEMBER, merged_into_user_id: KEPT_MEMBER },
            { _id: KEPT_MEMBER },
            { _id: OTHER_MEMBER },
          ]);
          const wanted = confirmedOrder(1);
          await h.storeConversions([wanted]);
          // OTHER_MEMBER is neither the closed account nor the kept one.
          await h.storeCompensations([sameKeyLine(idOf(wanted), OTHER_MEMBER)]);
          const from = Date.now();

          await expect(
            h.port().applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          ).resolves.toEqual({
            refuseNotice: true,
            outcome: 'take_back_recorded',
            episode: 1,
            amount: 50,
            currency: 'THB',
          });

          // The decoy line and the kept account's new line: none on MEMBER.
          const lines = await linesOf('take_back');
          expect(lines).toHaveLength(2);
          const kept = lines.filter(
            (line) => idText(line.user_id) === KEPT_MEMBER,
          );
          expect(kept).toHaveLength(1);
          expectLine(kept[0], 'take_back', KEPT_MEMBER, idOf(wanted));
          await sameKeyLineUntouched(OTHER_MEMBER, idOf(wanted));
          const at = await writtenTime(
            idOf(wanted),
            'partner_reversal_open_at',
            from,
          );
          await expectStored(
            [
              {
                ...wanted,
                partner_reversal_open_at: at,
                partner_reversal_count: 1,
              },
            ],
            [idOf(wanted)],
          );
        });

        it.each<[string, string]>([
          ['the closed account', MEMBER],
          ['the kept account', KEPT_MEMBER],
        ])(
          "after a merge, finishes the take-back from the line already stored on %s under the order's key: the stored amount answered, no second line, the marker opened",
          async (_label, holder) => {
            process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
            await h.storeOffers(CATALOGUE);
            await h.storeFeeStructures([FEE_STRUCTURE]);
            await h.storeMembers([
              { _id: MEMBER, merged_into_user_id: KEPT_MEMBER },
              { _id: KEPT_MEMBER },
              { _id: OTHER_MEMBER },
            ]);
            const wanted = confirmedOrder(1);
            await h.storeConversions([wanted]);
            // The line is found only through `holder`, one of the merged
            // member's two accounts. Its amount is its own (45 THB), so a
            // lookup that lost that account answers 50 or writes a second line.
            await h.storeCompensations([sameKeyLine(idOf(wanted), holder)]);
            const from = Date.now();

            await expect(
              h
                .port()
                .applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
            ).resolves.toEqual({
              refuseNotice: true,
              outcome: 'take_back_recorded',
              episode: 1,
              amount: 45,
              currency: 'THB',
            });

            expect(await h.storedAdjustments()).toHaveLength(1);
            await sameKeyLineUntouched(holder, idOf(wanted));
            const at = await writtenTime(
              idOf(wanted),
              'partner_reversal_open_at',
              from,
            );
            await expectStored(
              [
                {
                  ...wanted,
                  partner_reversal_open_at: at,
                  partner_reversal_count: 1,
                },
              ],
              [idOf(wanted)],
            );
          },
        );

        it('rejects on a broken store for a reversal it reads', async () => {
          await expectRejection(() =>
            h
              .brokenPort()
              .applyPartnerReversal(reversalNotice('rejected'), POSTBACK),
          );
        });
      });
    });

    describe('the Keep writes (Part 10)', () => {
      describe('recordHoldKeep', () => {
        it('keeps an open hold: sets the Keep record and the stamp in raw, answers true, and moves nothing else', async () => {
          const wanted = openHold(1);
          const other = openHold(3);
          await h.storeConversions([wanted, other]);

          await expect(h.port().recordHoldKeep(7001, KEEP, null)).resolves.toBe(
            true,
          );

          await expectStored([keptBy(wanted), other], [idOf(wanted)]);
        });

        it.each(RELEASABLE_QUARANTINE_REASONS.map((reason) => [reason]))(
          'keeps a hold flagged %s, a reason the reviewed release accepts',
          async (reason) => {
            const wanted = openHold(1, { flag_reason: reason });
            await h.storeConversions([wanted]);

            await expect(
              h.port().recordHoldKeep(7001, KEEP, null),
            ).resolves.toBe(true);

            await expectStored([keptBy(wanted)], [idOf(wanted)]);
          },
        );

        it.each([...NOT_OPEN_HOLD_DECOYS, ...ALREADY_KEPT_DECOYS])(
          'does not keep %s, which meets every other condition: answers false and the row stays as stored',
          async (_label, over, omit) => {
            const decoy = holdDecoy(over, omit);
            await h.storeConversions([decoy]);

            await expect(
              h.port().recordHoldKeep(7001, KEEP, null),
            ).resolves.toBe(false);

            await expectStored([decoy]);
          },
        );

        it.each([...NOT_OPEN_HOLD_DECOYS, ...ALREADY_KEPT_DECOYS])(
          'keeps the open hold and leaves %s stored before it as stored',
          async (_label, over, omit) => {
            if (
              h.capabilities?.supportsDuplicateConversionId === false &&
              !('conversion_id' in over)
            ) {
              return;
            }
            const decoy = holdDecoy(over, omit);
            const wanted = openHold(1);
            await h.storeConversions([decoy, wanted]);

            await expect(
              h.port().recordHoldKeep(7001, KEEP, null),
            ).resolves.toBe(true);

            await expectStored([decoy, keptBy(wanted)], [idOf(wanted)]);
          },
        );

        it('inside a run, the Keep is not seen outside before the commit, and is kept after it', async () => {
          const wanted = openHold(1);
          await h.storeConversions([wanted]);
          let answered: boolean | undefined;
          let seenInside: Row[] | undefined;

          await h.transactions().run(async (tx) => {
            answered = await h.port().recordHoldKeep(7001, KEEP, tx);
            seenInside = await h.storedConversions();
          });

          expect(answered).toBe(true);
          expect(seenInside?.map(withIdText)).toEqual([withIdText(wanted)]);
          await expectStored([keptBy(wanted)], [idOf(wanted)]);
        });

        it('inside a run that fails after the Keep, nothing is kept and the run rejects with its own error', async () => {
          const wanted = openHold(1);
          await h.storeConversions([wanted]);

          const error = await rejectionOf(() =>
            h.transactions().run(async (tx) => {
              await expect(
                h.port().recordHoldKeep(7001, KEEP, tx),
              ).resolves.toBe(true);
              throw AFTER_THE_WRITE;
            }),
          );

          expect(error).toBe(AFTER_THE_WRITE);
          await expectStored([wanted]);
        });

        it('inside a transaction its caller opened (the session bridge), the Keep commits and aborts with the caller', async () => {
          const committed = openHold(1);
          const aborted = openHold(3);
          await h.storeConversions([committed, aborted]);

          await h.callerTransaction(async (tx) => {
            await expect(h.port().recordHoldKeep(7001, KEEP, tx)).resolves.toBe(
              true,
            );
            await expectStored([committed, aborted]);
          });
          await expectStored([keptBy(committed), aborted], [idOf(committed)]);

          const error = await rejectionOf(() =>
            h.callerTransaction(async (tx) => {
              await expect(
                h.port().recordHoldKeep(7003, KEEP, tx),
              ).resolves.toBe(true);
              throw AFTER_THE_WRITE;
            }),
          );
          expect(error).toBe(AFTER_THE_WRITE);
          await expectStored([keptBy(committed), aborted], [idOf(committed)]);
        });

        it("on a caller's session with no open transaction, the Keep is stored before the session ends", async () => {
          const wanted = openHold(1);
          await h.storeConversions([wanted]);

          await h.idleSession(async (session) => {
            await expect(
              h.port().recordHoldKeep(7001, KEEP, null, session),
            ).resolves.toBe(true);
            await expectStored([keptBy(wanted)], [idOf(wanted)]);
          });
          await expectStored([keptBy(wanted)], [idOf(wanted)]);
        });

        it('rejects with the store failure, outside a run and inside one, and the run with it, and keeps nothing', async () => {
          const wanted = openHold(1);
          await h.storeConversions([wanted]);

          h.expectStoreFailure(
            await rejectionOf(() =>
              h.brokenPort().recordHoldKeep(7001, KEEP, null),
            ),
          );
          h.expectStoreFailure(
            await rejectionOf(() =>
              h
                .transactions()
                .run((tx) => h.brokenPort().recordHoldKeep(7001, KEEP, tx)),
            ),
          );
          await expectStored([wanted]);
        });

        it('two Keeps of one hold at once: one matches, and the hold holds that one Keep whole, over fresh rounds', async () => {
          for (let round = 0; round < 8; round += 1) {
            await h.reset();
            const wanted = openHold(1);
            await h.storeConversions([wanted]);

            const answers = await Promise.all([
              h.port().recordHoldKeep(7001, KEEP, null),
              h.port().recordHoldKeep(7001, OTHER_KEEP, null),
            ]);

            expect(answers.filter(Boolean)).toHaveLength(1);
            const winner = answers[0] ? KEEP : OTHER_KEEP;
            await expectStored([keptBy(wanted, winner)], [idOf(wanted)]);
          }
        });

        it('two runs open at once that Keep different holds both keep theirs, whichever commits first', async () => {
          const first = openHold(1);
          const second = openHold(3);
          await h.storeConversions([first, second]);

          const answers = await writesOpenTogether(h.transactions(), [
            (tx) => h.port().recordHoldKeep(7001, KEEP, tx),
            (tx) => h.port().recordHoldKeep(7003, OTHER_KEEP, tx),
          ]);

          expect(answers).toEqual([true, true]);
          await expectStored(
            [keptBy(first), keptBy(second, OTHER_KEEP)],
            [idOf(first), idOf(second)],
          );
        });
      });

      describe('recordHoldKeepNote', () => {
        it('on a kept hold with no change yet (version 0), sets the note change and version 1; the first Keep and everything else stay', async () => {
          const wanted = keptHold(1);
          const other = keptHold(3);
          await h.storeConversions([wanted, other]);

          await expect(
            h.port().recordHoldKeepNote(7001, noteWrite(0), null),
          ).resolves.toBe(true);

          await expectStored([noteChangedOn(wanted, 0), other], [idOf(wanted)]);
        });

        it('on version 2, replaces the earlier note change and sets version 3', async () => {
          const wanted = keptHold(1, {
            note_change: {
              note: 'An earlier note',
              by: 'Earlier Editor',
              at: day(19),
            },
            version: 2,
          });
          await h.storeConversions([wanted]);

          await expect(
            h.port().recordHoldKeepNote(7001, noteWrite(2), null),
          ).resolves.toBe(true);

          await expectStored([noteChangedOn(wanted, 2)], [idOf(wanted)]);
        });

        it('on a hold kept before the record existed, makes the record: the first Keep from the stamp, copied unchanged, the note change and version 1', async () => {
          const wanted = legacyHold(1);
          await h.storeConversions([wanted]);

          await expect(
            h.port().recordHoldKeepNote(7001, noteWrite(0, LEGACY_KEEP), null),
          ).resolves.toBe(true);

          await expectStored([noteChangedFromStamp(wanted)], [idOf(wanted)]);
        });

        const RECORD_DECOYS: [string, Row, string[], number][] = [
          ...NOT_OPEN_HOLD_DECOYS.map(
            ([label, over, omit]): [string, Row, string[], number] => [
              label,
              over,
              omit,
              0,
            ],
          ),
          [
            'a kept hold whose version moved on (1, read as 0)',
            { version: 1 },
            [],
            0,
          ],
          [
            'a kept hold whose version moved on (3, read as 2)',
            { version: 3 },
            [],
            2,
          ],
          ['a kept hold with no version, read as 2', {}, [], 2],
        ];

        it.each(RECORD_DECOYS)(
          'does not change the note of %s: answers false and the row stays as stored',
          async (label, over, omit, version) => {
            const decoy = label.startsWith('a kept hold')
              ? keptHold(2, over, { conversion_id: 7001 })
              : keptHold(2, {}, { conversion_id: 7001, ...over }, omit);
            await h.storeConversions([decoy]);

            await expect(
              h.port().recordHoldKeepNote(7001, noteWrite(version), null),
            ).resolves.toBe(false);

            await expectStored([decoy]);
          },
        );

        it.each(RECORD_DECOYS)(
          'changes the note of the kept hold and leaves %s stored before it as stored',
          async (label, over, omit, version) => {
            if (h.capabilities?.supportsDuplicateConversionId === false) return;
            const decoy = label.startsWith('a kept hold')
              ? keptHold(2, over, { conversion_id: 7001 })
              : keptHold(2, {}, { conversion_id: 7001, ...over }, omit);
            const wanted = keptHold(1, version === 0 ? {} : { version });
            await h.storeConversions([decoy, wanted]);

            await expect(
              h.port().recordHoldKeepNote(7001, noteWrite(version), null),
            ).resolves.toBe(true);

            await expectStored(
              [decoy, noteChangedOn(wanted, version)],
              [idOf(wanted)],
            );
          },
        );

        it.each<Decoy>([
          [
            'a hold whose Keep record is not an object',
            { [HOLD_KEEP_FIELD]: 'kept' },
            [],
          ],
          [
            'a hold whose Keep record is stored as null',
            { [HOLD_KEEP_FIELD]: null },
            [],
          ],
          ['a hold kept before the record existed', {}, [HOLD_KEEP_FIELD]],
        ])(
          'does not change the note on the record of %s: answers false and the row stays as stored',
          async (_label, over, omit) => {
            const decoy = keptHold(
              2,
              {},
              { conversion_id: 7001, ...over },
              omit,
            );
            await h.storeConversions([decoy]);

            await expect(
              h.port().recordHoldKeepNote(7001, noteWrite(0), null),
            ).resolves.toBe(false);

            await expectStored([decoy]);
          },
        );

        it.each<Decoy>([
          ...NOT_OPEN_HOLD_DECOYS,
          [
            'a hold that has the record as well as the stamp',
            { [HOLD_KEEP_FIELD]: { ...FIRST_KEEP } },
            [],
          ],
          [
            'a hold whose record is stored as null',
            { [HOLD_KEEP_FIELD]: null },
            [],
          ],
          ['a hold with no stamp in raw', { raw: holdRaw(2, {}) }, []],
        ])(
          'does not make the record from the stamp of %s: answers false, and leaves it stored before a hold that takes it',
          async (_label, over, omit) => {
            if (
              h.capabilities?.supportsDuplicateConversionId === false &&
              !('conversion_id' in over)
            ) {
              return;
            }
            const decoy = legacyHold(2, { conversion_id: 7001, ...over }, omit);
            await h.storeConversions([decoy]);

            await expect(
              h
                .port()
                .recordHoldKeepNote(7001, noteWrite(0, LEGACY_KEEP), null),
            ).resolves.toBe(false);
            await expectStored([decoy]);

            const wanted = legacyHold(1);
            await h.storeConversions([wanted]);
            await expect(
              h
                .port()
                .recordHoldKeepNote(7001, noteWrite(0, LEGACY_KEEP), null),
            ).resolves.toBe(true);
            await expectStored(
              [decoy, noteChangedFromStamp(wanted)],
              [idOf(wanted)],
            );
          },
        );

        it('inside a transaction its caller opened (the session bridge), the note change commits and aborts with the caller', async () => {
          const committed = keptHold(1);
          const aborted = keptHold(3);
          await h.storeConversions([committed, aborted]);

          await h.callerTransaction(async (tx) => {
            await expect(
              h.port().recordHoldKeepNote(7001, noteWrite(0), tx),
            ).resolves.toBe(true);
            await expectStored([committed, aborted]);
          });
          await expectStored(
            [noteChangedOn(committed, 0), aborted],
            [idOf(committed)],
          );

          const error = await rejectionOf(() =>
            h.callerTransaction(async (tx) => {
              await expect(
                h.port().recordHoldKeepNote(7003, noteWrite(0), tx),
              ).resolves.toBe(true);
              throw AFTER_THE_WRITE;
            }),
          );
          expect(error).toBe(AFTER_THE_WRITE);
          await expectStored(
            [noteChangedOn(committed, 0), aborted],
            [idOf(committed)],
          );
        });

        it('inside a run that fails after the note change, the note is not changed and the run rejects with its own error', async () => {
          const wanted = keptHold(1);
          await h.storeConversions([wanted]);

          const error = await rejectionOf(() =>
            h.transactions().run(async (tx) => {
              await expect(
                h.port().recordHoldKeepNote(7001, noteWrite(0), tx),
              ).resolves.toBe(true);
              throw AFTER_THE_WRITE;
            }),
          );

          expect(error).toBe(AFTER_THE_WRITE);
          await expectStored([wanted]);
        });

        it("on a caller's session with no open transaction, the note change is stored before the session ends", async () => {
          const wanted = keptHold(1);
          await h.storeConversions([wanted]);

          await h.idleSession(async (session) => {
            await expect(
              h.port().recordHoldKeepNote(7001, noteWrite(0), null, session),
            ).resolves.toBe(true);
            await expectStored([noteChangedOn(wanted, 0)], [idOf(wanted)]);
          });
          await expectStored([noteChangedOn(wanted, 0)], [idOf(wanted)]);
        });

        it('rejects with the store failure, outside a run and inside one, and the run with it, and changes nothing', async () => {
          const wanted = keptHold(1);
          await h.storeConversions([wanted]);

          h.expectStoreFailure(
            await rejectionOf(() =>
              h.brokenPort().recordHoldKeepNote(7001, noteWrite(0), null),
            ),
          );
          h.expectStoreFailure(
            await rejectionOf(() =>
              h
                .transactions()
                .run((tx) =>
                  h.brokenPort().recordHoldKeepNote(7001, noteWrite(0), tx),
                ),
            ),
          );
          await expectStored([wanted]);
        });

        it('two note changes at once on the version read: one matches, and the record holds that one change whole, over fresh rounds', async () => {
          for (let round = 0; round < 8; round += 1) {
            await h.reset();
            const wanted = keptHold(1);
            await h.storeConversions([wanted]);

            const answers = await Promise.all([
              h.port().recordHoldKeepNote(7001, noteWrite(0), null),
              h
                .port()
                .recordHoldKeepNote(
                  7001,
                  noteWrite(0, null, OTHER_NOTE_CHANGE),
                  null,
                ),
            ]);

            expect(answers.filter(Boolean)).toHaveLength(1);
            const winner = answers[0] ? NOTE_CHANGE : OTHER_NOTE_CHANGE;
            await expectStored(
              [noteChangedOn(wanted, 0, winner)],
              [idOf(wanted)],
            );
          }
        });

        it('two runs open at once that change the notes of different Keeps both change theirs, whichever commits first', async () => {
          const first = keptHold(1);
          const second = keptHold(3);
          await h.storeConversions([first, second]);

          const answers = await writesOpenTogether(h.transactions(), [
            (tx) => h.port().recordHoldKeepNote(7001, noteWrite(0), tx),
            (tx) =>
              h
                .port()
                .recordHoldKeepNote(
                  7003,
                  noteWrite(0, null, OTHER_NOTE_CHANGE),
                  tx,
                ),
          ]);

          expect(answers).toEqual([true, true]);
          await expectStored(
            [
              noteChangedOn(first, 0),
              noteChangedOn(second, 0, OTHER_NOTE_CHANGE),
            ],
            [idOf(first), idOf(second)],
          );
        });
      });
    });

    describe('a store failure', () => {
      it.each<[string, (port: ConversionIngestPort) => Promise<unknown>]>([
        ['involveOfferMerchant', (p) => p.involveOfferMerchant(10)],
        [
          'relinkedInvolveOfferMerchant',
          (p) => p.relinkedInvolveOfferMerchant(PARTNER_ID),
        ],
        ['legacyOfferMerchant', (p) => p.legacyOfferMerchant(10)],
        [
          'hasManualProviderBinding with a partner merchant',
          (p) => p.hasManualProviderBinding(PARTNER_ID, PARTNER_MERCHANT_ID),
        ],
        [
          'hasManualProviderBinding with no partner merchant',
          (p) => p.hasManualProviderBinding(PARTNER_ID, null),
        ],
        [
          'relinkedInvolveCatalogueIdentity',
          (p) => p.relinkedInvolveCatalogueIdentity(PARTNER_ID),
        ],
        ['hasMint', (p) => p.hasMint(MEMBER, 'involve', DIRECT)],
        [
          'hasMint on another network',
          (p) => p.hasMint(MEMBER, 'impact', DIRECT),
        ],
        ['firstMint', (p) => p.firstMint(MEMBER, 'involve', DIRECT)],
        ['mintIds', (p) => p.mintIds(MEMBER, 'involve', [DIRECT, RELINKED])],
        [
          'networkOrderRow',
          (p) =>
            p.networkOrderRow(
              'optimise',
              'OPT-1',
              [4503599627370501, 31000001],
            ),
        ],
        [
          'postbackPredecessor for involve',
          (p) => p.postbackPredecessor(7001, 'involve', null),
        ],
        [
          'postbackPredecessor for another network',
          (p) => p.postbackPredecessor(7001, 'optimise', 'ORDER-1'),
        ],
        ['pinnedFxRow', (p) => p.pinnedFxRow(7001)],
        ['manualAttributionRow', (p) => p.manualAttributionRow(7001)],
        ['conversionRow', (p) => p.conversionRow(7001)],
        ['involveConversionRow', (p) => p.involveConversionRow(7001)],
        ['conversionRowCount', (p) => p.conversionRowCount(7001)],
        ['claimAttachRow', (p) => p.claimAttachRow(7001)],
        [
          'stampPartnerStatus for involve',
          (p) => p.stampPartnerStatus(7001, 'involve', 'paid'),
        ],
        [
          'stampPartnerStatus for another network',
          (p) => p.stampPartnerStatus(7001, 'optimise', 'approved'),
        ],
        ['stampPartnerPaidTime', (p) => p.stampPartnerPaidTime(7001, day(9))],
        [
          'stampApprovedTime with no creation bound',
          (p) => p.stampApprovedTime(7001, 'involve', day(9), null),
        ],
        [
          'stampApprovedTime with a creation bound',
          (p) => p.stampApprovedTime(7001, 'optimise', day(9), day(5)),
        ],
        ['stampReleaseRefusal', (p) => p.stampReleaseRefusal(7001, REFUSAL)],
        [
          'orderCompensation',
          (p) => p.orderCompensation(MEMBER, [ORDER_KEY, SECOND_ORDER_KEY]),
        ],
        [
          'ownedManualOfferActivation',
          (p) =>
            p.ownedManualOfferActivation(
              hex(1201),
              MEMBER,
              PARTNER_ID,
              RECEIPT_AT,
            ),
        ],
        ['activationEvent', (p) => p.activationEvent(hex(1201))],
      ])(
        'rejects from %s and never answers null, false, zero or empty',
        async (_name, call) => {
          await expectRejection(() => call(h.brokenPort()));
        },
      );

      it.each<[string, (port: ConversionIngestPort) => Promise<unknown>]>([
        ['recordHoldKeep', (p) => p.recordHoldKeep(7001, KEEP, null)],
        [
          'recordHoldKeepNote',
          (p) => p.recordHoldKeepNote(7001, noteWrite(0), null),
        ],
      ])(
        'rejects from %s with the store failure itself, not an error made from it',
        async (_name, call) => {
          h.expectStoreFailure(await rejectionOf(() => call(h.brokenPort())));
        },
      );
    });
  });
}
