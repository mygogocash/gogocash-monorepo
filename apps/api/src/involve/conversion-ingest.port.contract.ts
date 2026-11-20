import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import { CLAIM_ATTACH_RAW_FIELDS } from './claim-attach-unattributed';
import {
  RELEASE_RECORD_FIELDS,
  type ConversionIngestPort,
  type MintIdentity,
  type MintNetwork,
} from './conversion-ingest.port';
import { HOLD_KEEP_FIELD } from './hold-keep-record';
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

export interface ConversionIngestContractHarness {
  port(): ConversionIngestPort;
  reset(): Promise<void>;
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
  /** A port over a store whose every read and write fails. */
  brokenPort(): ConversionIngestPort;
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
          await seed();

          expectStoredRow(await h.port().involveConversionRow(id), wanted);
        },
      );

      it.each(WANTED)(
        'claimAttachRow finds the row of conversion id %s, not its decoy',
        async (id, wanted) => {
          await seed();

          expectStoredRow(
            await h.port().claimAttachRow(id),
            selecting(wanted, CLAIM_ATTACH_PATHS),
          );
        },
      );

      it('manualAttributionRow finds the involve row and the row with no source field, and not the row whose source is null', async () => {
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
          await h.storeConversions([
            conv(1, { _id: hex(741), source: 'involve' }),
            conv(1, { _id: hex(742), ...over }, omit),
          ]);

          await expect(h.port().conversionRowCount(7001)).resolves.toBe(2);
        },
      );

      it('answers 3 for three rows that share the id', async () => {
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
    });
  });
}
