/**
 * READ-ONLY readiness check for #3054 step 1, before anyone sets
 * SHOP_NOW_PAGE_MINT_ENABLED. It does not set that switch and it does not
 * write.
 *
 * For every programme with a saved Shop Now page it prints PASS or the reason
 * the page fails, using checkShopNowUrl — the same function the offer save and
 * the mint use. It counts members who already hold that programme's saved
 * default link, and counts old Involve links with no destination separately.
 * It reads how many Involve mints are left in the quota window (the same match
 * and window as InvolveMintQuotaService.snapshot, which only reads). READY
 * means every saved page passes and that remainder covers the members who
 * would mint a new page. Anything else is NOT READY, with the reasons.
 *
 * Prints counts and programme names only. No ids, links, tokens or secrets.
 *
 * Usage, from apps/api:
 *   MONGO_URI='<read-only uri>' npm run check:shop-now-page-readiness [-- --json]
 */

import { createHash } from 'node:crypto';

import 'dotenv/config';
import mongoose from 'mongoose';
import type { Pool } from 'pg';

import { shopHomeLandingUrl } from 'src/affiliate/member-tag';
import { reviewedMerchantAuthorities } from 'src/affiliate/merchant-authorities';
import {
  checkShopNowUrl,
  type ShopNowUrlOffer,
} from 'src/affiliate/shop-now-url';
import type { NetworkSource } from 'src/affiliate/affiliate-provider.interface';
import { involveGeneralDestinationHash } from 'src/involve/involve-general-destination';
import {
  involveMintQuotaCovers,
  involveMintQuotaHeadroom,
  involveMintQuotaWindowStart,
  readInvolveMintQuotaPolicy,
} from 'src/involve/involve-mint-quota.policy';
import { INVOLVE_MINT_QUOTA_MATCH } from 'src/involve/involve-mint-quota.service';
import { XTRA_CLICK_SOURCE } from 'src/involve/schemas/deeplink.schema';
import { optimiseGeneralDestinationHash } from 'src/optimise/optimise-general-destination';

import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgReadOnlyCursor,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import {
  describeMongoTarget,
  parseReadOnlyAuditArgs,
  readOnlyAuditDb,
  redactSecrets,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

const OFFER_COLLECTION = 'offers';
const DEEPLINK_COLLECTION = 'deeplinks';

export const SHOP_NOW_READINESS_CONNECTION = {
  readPreference: 'secondaryPreferred' as const,
  autoIndex: false,
  autoCreate: false,
  appName: 'check-shop-now-page-readiness',
  serverSelectionTimeoutMS: 15_000,
  socketTimeoutMS: 120_000,
};

const USAGE = `Usage, from apps/api:
  MONGO_URI='<read-only uri>' npm run check:shop-now-page-readiness [-- --json]

Read-only (#3054 step 1). Lists every programme with a saved Shop Now page
(PASS, or the reason it fails), counts members holding a saved default link
and, separately, old links with no destination, and reads the Involve quota
left. The last verdict line is READY or NOT READY.

Prints counts and programme names only. There is no apply mode: --json changes
nothing, and any write-looking flag is refused.

Requires MONGO_URI (use a read-only user). Exit codes: 0 the check ran,
1 runtime error, 2 usage or refused.`;

export class ShopNowReadinessWriteRefusedError extends Error {
  override name = 'ShopNowReadinessWriteRefusedError';
}

const COLLECTION_WRITE_METHODS = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'bulkWrite',
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp',
  'createIndex',
  'createIndexes',
  'dropIndex',
  'dropIndexes',
  'drop',
  'rename',
] as const;

const DB_WRITE_METHODS = [
  'createCollection',
  'dropCollection',
  'dropDatabase',
  'renameCollection',
] as const;

type Method = (...args: unknown[]) => unknown;

function pipelineWrites(pipeline: unknown): boolean {
  return (
    Array.isArray(pipeline) &&
    pipeline.some(
      (stage) =>
        typeof stage === 'object' &&
        stage !== null &&
        ('$out' in stage || '$merge' in stage),
    )
  );
}

/**
 * Installed before the connection opens. Mongoose reaches Mongo through
 * `mongoose.mongo`, so refusing these prototypes refuses every write,
 * including a $out or $merge stage. Returns the undo, for tests.
 */
export function refuseShopNowReadinessWrites(): () => void {
  const saved: Array<[object, string, PropertyDescriptor | undefined]> = [];
  const put = (target: object, name: string, value: unknown): void => {
    saved.push([target, name, Object.getOwnPropertyDescriptor(target, name)]);
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value,
    });
  };
  const refuse = (target: object, names: readonly string[]): void => {
    for (const name of names) {
      put(target, name, () => {
        throw new ShopNowReadinessWriteRefusedError(
          `${name} refused: the Shop Now page readiness check never writes.`,
        );
      });
    }
  };
  const guardAggregate = (target: object): void => {
    const original = (target as Record<string, Method>).aggregate;
    put(
      target,
      'aggregate',
      function (this: unknown, ...args: unknown[]): unknown {
        if (pipelineWrites(args[0])) {
          throw new ShopNowReadinessWriteRefusedError(
            'aggregate refused: a $out or $merge stage writes',
          );
        }
        return original.apply(this, args);
      },
    );
  };
  const { Collection, Db } = mongoose.mongo;
  refuse(Collection.prototype, COLLECTION_WRITE_METHODS);
  refuse(Db.prototype, DB_WRITE_METHODS);
  guardAggregate(Collection.prototype);
  guardAggregate(Db.prototype);
  return () => {
    for (const [target, name, descriptor] of saved.reverse()) {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else delete (target as Record<string, unknown>)[name];
    }
  };
}

export type ShopNowProgrammeResult = {
  name: string;
  source: string;
  status: 'PASS' | 'FAIL';
  reason?: string;
};

export type ShopNowQuotaReport = {
  capped: boolean;
  cap: number;
  used: number;
  /** Null when the quota is uncapped (cap 0). */
  left: number | null;
  windowDays: number;
  covers: boolean;
};

export type ShopNowPageReadiness = {
  programmes: ShopNowProgrammeResult[];
  savedDefaultMembers: number;
  legacyNoDestinationMembers: number;
  pageMintsToCover: number;
  quota: ShopNowQuotaReport;
  ready: boolean;
  reasons: string[];
};

export type ShopNowProgrammeRow = {
  name: string;
  source?: string | null;
  offerId: number;
  merchantId: number;
  trackingLink?: string | null;
  merchantDomains?: unknown;
  shopNowUrl: string;
};

/** A deeplink row with the link itself left out. */
export type ShopNowHolderRow = {
  userId: string;
  offerId: number;
  merchantId: number;
  source?: string | null;
  destinationUrl?: string | null;
  destinationHash?: string | null;
  /** True when the document has no destination_hash field at all. */
  hashMissing: boolean;
};

export type ShopNowReadinessInput = {
  programmes: readonly ShopNowProgrammeRow[];
  holders: readonly ShopNowHolderRow[];
  quotaUsed: number;
  now?: Date;
  env?: NodeJS.ProcessEnv;
};

const UNSAFE_NAME =
  /https?:\/\/|mongodb(?:\+srv)?:\/\/|\b[a-f0-9]{24}\b|\b[a-f0-9]{64}\b/i;

function programmeName(display: unknown, fallback: unknown): string {
  const raw = [display, fallback].find(
    (value) => typeof value === 'string' && value.trim(),
  );
  if (typeof raw !== 'string') return 'unnamed programme';
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || UNSAFE_NAME.test(name)) return 'unnamed programme';
  return name;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function mintingSource(source: string): NetworkSource | null {
  switch (source) {
    case 'involve':
    case 'optimise':
    case 'accesstrade':
    case 'impact':
      return source;
    default:
      return null;
  }
}

type DefaultDestination = {
  hash: string | null;
  /** Empty string means the stored destination is blank. Null means the hash alone identifies it. */
  url: string | null;
};

function defaultDestination(
  source: string,
  merchantDomains: unknown,
  trackingLink: string | null | undefined,
): DefaultDestination {
  const network = mintingSource(source);
  if (!network) return { hash: null, url: null };
  switch (network) {
    case 'involve':
      return { hash: involveGeneralDestinationHash(), url: null };
    case 'optimise':
      return { hash: optimiseGeneralDestinationHash(), url: '' };
    case 'accesstrade': {
      const { authorities } = reviewedMerchantAuthorities('accesstrade', {
        merchant_domains: merchantDomains as string[] | undefined,
        preview_url: undefined,
      });
      const home = shopHomeLandingUrl(authorities);
      return { hash: home ? sha256(home) : null, url: home };
    }
    case 'impact': {
      const link = trackingLink?.trim() ? trackingLink.trim() : null;
      return { hash: link ? sha256(link) : null, url: link };
    }
    default: {
      const exhaustive: never = network;
      return exhaustive;
    }
  }
}

type ClassifiedProgramme = ShopNowProgrammeResult & {
  offerId: number;
  merchantId: number;
  canonicalUrl?: string;
  defaultDestination: DefaultDestination;
  involve: boolean;
};

function classifyProgramme(row: ShopNowProgrammeRow): ClassifiedProgramme {
  const source = String(row.source ?? 'involve');
  const offer: ShopNowUrlOffer = {
    source: row.source,
    offer_id: row.offerId,
    merchant_id: row.merchantId,
    tracking_link: row.trackingLink,
    merchant_domains: row.merchantDomains,
  };
  const checked = checkShopNowUrl(row.shopNowUrl, offer);
  const name = row.name;
  const base = {
    name,
    source,
    offerId: row.offerId,
    merchantId: row.merchantId,
    defaultDestination: defaultDestination(
      source,
      row.merchantDomains,
      row.trackingLink,
    ),
    involve: source === 'involve',
  };
  if (checked.ok) {
    return { ...base, status: 'PASS', canonicalUrl: checked.url };
  }
  return { ...base, status: 'FAIL', reason: checked.reason };
}

function holderBelongs(
  row: ShopNowHolderRow,
  programme: ClassifiedProgramme,
): boolean {
  if (row.offerId !== programme.offerId) return false;
  if (row.merchantId !== programme.merchantId) return false;
  if (row.source === XTRA_CLICK_SOURCE) return false;
  if (programme.involve) return !row.source || row.source === 'involve';
  return row.source === programme.source;
}

function holdsSavedDefault(
  row: ShopNowHolderRow,
  programme: ClassifiedProgramme,
): boolean {
  const expected = programme.defaultDestination;
  if (!expected.hash || row.destinationHash !== expected.hash) return false;
  if (!holderBelongs(row, programme)) return false;
  if (expected.url === null) return true;
  if (expected.url === '') return !row.destinationUrl;
  return row.destinationUrl === expected.url;
}

function holdsLegacyNoDestination(
  row: ShopNowHolderRow,
  programme: ClassifiedProgramme,
): boolean {
  if (!programme.involve || !row.hashMissing) return false;
  if (!holderBelongs(row, programme)) return false;
  return !row.destinationUrl;
}

function holdsPage(
  row: ShopNowHolderRow,
  programme: ClassifiedProgramme,
): boolean {
  if (!programme.canonicalUrl || !holderBelongs(row, programme)) return false;
  if (row.destinationUrl === programme.canonicalUrl) return true;
  return row.destinationHash === sha256(programme.canonicalUrl);
}

const NO_PAGE = 'No programme has a saved Shop Now page.';

function programmeKey(programme: ClassifiedProgramme): string {
  return `${programme.source}\n${programme.offerId}\n${programme.merchantId}`;
}

export function assessShopNowPageReadiness(
  input: ShopNowReadinessInput,
): ShopNowPageReadiness {
  const classified = input.programmes.map(classifyProgramme);
  const labels = programmeLabels(classified);
  const savedDefaults = new Set<string>();
  const legacy = new Set<string>();
  const pagesHeld = new Set<string>();
  const needsMint = new Map<string, Set<string>>();

  for (const row of input.holders) {
    if (!row.userId) continue;
    for (const programme of classified) {
      if (!holderBelongs(row, programme)) continue;
      const key = programmeKey(programme);
      const slot = `${key}\n${row.userId}`;
      if (holdsPage(row, programme)) pagesHeld.add(slot);
      if (holdsSavedDefault(row, programme)) savedDefaults.add(slot);
      if (holdsLegacyNoDestination(row, programme)) legacy.add(slot);
    }
  }

  for (const programme of classified) {
    if (programme.status !== 'PASS' || !programme.involve) continue;
    const key = programmeKey(programme);
    const members = needsMint.get(key) ?? new Set<string>();
    const consider = (slots: Set<string>): void => {
      for (const slot of slots) {
        if (!slot.startsWith(`${key}\n`) || pagesHeld.has(slot)) continue;
        members.add(slot.slice(key.length + 1));
      }
    };
    consider(savedDefaults);
    consider(legacy);
    needsMint.set(key, members);
  }
  const pageMintsToCover = [...needsMint.values()].reduce(
    (sum, members) => sum + members.size,
    0,
  );

  const policy = readInvolveMintQuotaPolicy(input.env);
  const headroom = involveMintQuotaHeadroom(policy, input.quotaUsed);
  const covers = involveMintQuotaCovers(headroom, pageMintsToCover);
  const programmes = classified.map((programme, index) => {
    const result: ShopNowProgrammeResult = {
      name: labels[index] ?? programme.name,
      source: programme.source,
      status: programme.status,
    };
    if (programme.reason) result.reason = programme.reason;
    return result;
  });
  const reasons: string[] = [];
  if (programmes.length === 0) reasons.push(NO_PAGE);
  for (const programme of programmes) {
    if (programme.status === 'FAIL') {
      reasons.push(
        `${programme.name} (${programme.source}): ${programme.reason ?? 'The Shop now page failed its check.'}`,
      );
    }
  }
  if (!covers) {
    reasons.push(
      `Involve quota left ${headroom.left} does not cover ${pageMintsToCover} members who would mint a new page.`,
    );
  }
  return {
    programmes,
    savedDefaultMembers: savedDefaults.size,
    legacyNoDestinationMembers: legacy.size,
    pageMintsToCover,
    quota: {
      capped: headroom.capped,
      cap: policy.cap,
      used: input.quotaUsed,
      left: headroom.capped ? headroom.left : null,
      windowDays: policy.windowDays,
      covers,
    },
    ready: reasons.length === 0,
    reasons,
  };
}

function programmeLabels(programmes: readonly ClassifiedProgramme[]): string[] {
  const seen = new Map<string, number>();
  return programmes.map((programme) => {
    const base = `${programme.name} (${programme.source})`;
    const next = (seen.get(base) ?? 0) + 1;
    seen.set(base, next);
    const label = next === 1 ? programme.name : `${programme.name} (${next})`;
    return label;
  });
}

const REDACT =
  /mongodb(?:\+srv)?:\/\/\S+|https?:\/\/\S+|\b[a-f0-9]{24}\b|\b[a-f0-9]{64}\b/gi;

/** Drops links, Mongo URIs, object ids and long hashes from anything printed. */
export function redactReadinessText(text: string): string {
  return text.replace(REDACT, '[redacted]');
}

function quotaLine(report: ShopNowPageReadiness): string {
  const { quota, pageMintsToCover } = report;
  if (!quota.capped) {
    return `Involve quota: uncapped, so it covers ${pageMintsToCover} members.`;
  }
  const verb = quota.covers ? 'covers' : 'does not cover';
  return `Involve quota left: ${quota.left} of ${quota.cap} over ${quota.windowDays} days, which ${verb} ${pageMintsToCover} members.`;
}

export function formatShopNowPageReadiness(
  report: ShopNowPageReadiness,
): string {
  const lines = ['Shop Now page readiness (#3054)', ''];
  if (report.programmes.length === 0) {
    lines.push(NO_PAGE);
  }
  for (const programme of report.programmes) {
    const label = `${programme.name} (${programme.source})`;
    lines.push(
      programme.status === 'PASS'
        ? `${label}: PASS`
        : `${label}: FAIL — ${programme.reason ?? 'The Shop now page failed its check.'}`,
    );
  }
  lines.push(
    '',
    `Members holding a saved default link: ${report.savedDefaultMembers}`,
    `Members holding an old link with no destination: ${report.legacyNoDestinationMembers}`,
    quotaLine(report),
    '',
    report.ready ? 'READY' : 'NOT READY',
  );
  if (!report.ready) {
    for (const reason of report.reasons) lines.push(`- ${reason}`);
  }
  return redactReadinessText(lines.join('\n'));
}

export function shopNowPageReadinessJson(
  report: ShopNowPageReadiness,
): ShopNowPageReadiness {
  return {
    programmes: report.programmes.map((programme) => ({
      name: redactReadinessText(programme.name),
      source: programme.source,
      status: programme.status,
      ...(programme.reason
        ? { reason: redactReadinessText(programme.reason) }
        : {}),
    })),
    savedDefaultMembers: report.savedDefaultMembers,
    legacyNoDestinationMembers: report.legacyNoDestinationMembers,
    pageMintsToCover: report.pageMintsToCover,
    quota: report.quota,
    ready: report.ready,
    reasons: report.reasons.map(redactReadinessText),
  };
}

const OFFER_PROJECTION = {
  _id: 0,
  source: 1,
  offer_id: 1,
  merchant_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  tracking_link: 1,
  merchant_domains: 1,
  shop_now_url: 1,
} as const;

const HOLDER_PROJECTION = {
  _id: 0,
  user_id: 1,
  offer_id: 1,
  merchant_id: 1,
  source: 1,
  destination_url: 1,
  destination_hash: 1,
} as const;

function finiteId(value: unknown): number | null {
  const id = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

function memberId(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (
    typeof value === 'object' &&
    value !== null &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const hex = (value as { toHexString: () => string }).toHexString();
    return hex.trim() ? hex : null;
  }
  return null;
}

export async function loadShopNowPageReadiness(
  db: ReadOnlyAuditDb,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ShopNowPageReadiness> {
  const offers = await db
    .collection(OFFER_COLLECTION)
    .find({ shop_now_url: { $type: 'string' } }, OFFER_PROJECTION)
    .toArray();
  const programmes: ShopNowProgrammeRow[] = [];
  for (const offer of offers) {
    const shopNowUrl =
      typeof offer.shop_now_url === 'string' ? offer.shop_now_url.trim() : '';
    const offerId = finiteId(offer.offer_id);
    const merchantId = finiteId(offer.merchant_id);
    if (!shopNowUrl) continue;
    // A row with no numeric identity is still checked. Negative ids cannot
    // match a real deeplink, so it adds no members.
    const unreadable = programmes.filter(
      (programme) => programme.offerId < 0,
    ).length;
    programmes.push({
      name: programmeName(offer.offer_name_display, offer.offer_name),
      source: typeof offer.source === 'string' ? offer.source : null,
      offerId: offerId ?? -(unreadable + 1),
      merchantId: merchantId ?? -(unreadable + 1),
      trackingLink:
        typeof offer.tracking_link === 'string' ? offer.tracking_link : null,
      merchantDomains: offer.merchant_domains,
      shopNowUrl,
    });
  }

  const holders: ShopNowHolderRow[] = [];
  if (programmes.length > 0) {
    const rows = await db
      .collection(DEEPLINK_COLLECTION)
      .find(
        {
          source: { $ne: XTRA_CLICK_SOURCE },
          $or: programmes.map((programme) => ({
            offer_id: programme.offerId,
            merchant_id: programme.merchantId,
          })),
        },
        HOLDER_PROJECTION,
      )
      .toArray();
    for (const row of rows) {
      const userId = memberId(row.user_id);
      const offerId = finiteId(row.offer_id);
      const merchantId = finiteId(row.merchant_id);
      if (!userId || offerId === null || merchantId === null) continue;
      holders.push({
        userId,
        offerId,
        merchantId,
        source: typeof row.source === 'string' ? row.source : null,
        destinationUrl:
          typeof row.destination_url === 'string' ? row.destination_url : null,
        destinationHash:
          typeof row.destination_hash === 'string'
            ? row.destination_hash
            : null,
        hashMissing: !Object.prototype.hasOwnProperty.call(
          row,
          'destination_hash',
        ),
      });
    }
  }

  const policy = readInvolveMintQuotaPolicy(env);
  const quotaUsed = await db.collection(DEEPLINK_COLLECTION).countDocuments({
    ...INVOLVE_MINT_QUOTA_MATCH,
    createdAt: { $gte: involveMintQuotaWindowStart(policy, now) },
  });
  return assessShopNowPageReadiness({
    programmes,
    holders,
    quotaUsed,
    now,
    env,
  });
}

export function createShopNowReadinessPostgresDb(
  pool: Pool,
  schema?: string,
): ReadOnlyAuditDb {
  const offersTable = pgScriptTable('offers', schema);
  const deeplinksTable = pgScriptTable('deeplinks', schema);

  return {
    collection(name: string) {
      return {
        find(filter: Record<string, unknown>) {
          return pgReadOnlyCursor(async () => {
            if (name === OFFER_COLLECTION) {
              const { rows } = await pool.query<Record<string, unknown>>(
                `SELECT source, offer_id, merchant_id, offer_name, offer_name_display,
                        tracking_link, merchant_domains, shop_now_url
                 FROM ${offersTable}
                 WHERE shop_now_url IS NOT NULL`,
              );
              return rows;
            }
            if (name === DEEPLINK_COLLECTION) {
              const orPairs = (
                (filter.$or as Array<Record<string, unknown>> | undefined) ?? []
              ).map((entry) => ({
                offer_id: Number(entry.offer_id),
                merchant_id: Number(entry.merchant_id),
              }));
              if (orPairs.length === 0) return [];
              const { rows } = await pool.query<Record<string, unknown>>(
                `SELECT d.user_id, d.offer_id, d.merchant_id, d.source,
                        d.destination_url, d.destination_hash, d.destination_hash_kind
                 FROM ${deeplinksTable} d
                 WHERE d.source IS DISTINCT FROM $1
                   AND COALESCE(d.offer_id_kind, 'number') = 'number'
                   AND EXISTS (
                     SELECT 1
                     FROM jsonb_to_recordset($2::jsonb) AS p(offer_id bigint, merchant_id bigint)
                     WHERE d.offer_id = p.offer_id AND d.merchant_id = p.merchant_id
                   )`,
                [XTRA_CLICK_SOURCE, JSON.stringify(orPairs)],
              );
              return rows.map((row) => {
                const mapped: Record<string, unknown> = {
                  user_id: row.user_id,
                  offer_id: row.offer_id,
                  merchant_id: row.merchant_id,
                  source: row.source,
                  destination_url: row.destination_url,
                };
                if (
                  row.destination_hash_kind !== null &&
                  row.destination_hash_kind !== undefined
                ) {
                  mapped.destination_hash = row.destination_hash;
                }
                return mapped;
              });
            }
            throw new Error(
              `Unsupported Postgres shop-now readiness collection: "${name}"`,
            );
          });
        },
        async countDocuments(filter: Record<string, unknown>) {
          if (name !== DEEPLINK_COLLECTION) {
            throw new Error(
              `Unsupported Postgres countDocuments collection: "${name}"`,
            );
          }
          const createdAfter = (filter.createdAt as { $gte?: Date } | undefined)
            ?.$gte;
          const { rows } = await pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM ${deeplinksTable}
             WHERE source IS DISTINCT FROM $1
               AND created_at >= $2`,
            [XTRA_CLICK_SOURCE, createdAfter ?? new Date(0)],
          );
          return rows[0]?.cnt ?? 0;
        },
      };
    },
  };
}

export async function loadShopNowPageReadinessPostgres(
  pool: Pool,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
  schema?: string,
): Promise<ShopNowPageReadiness> {
  return loadShopNowPageReadiness(
    createShopNowReadinessPostgresDb(pool, schema),
    now,
    env,
  );
}

export async function runShopNowPageReadinessCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let parsed: ReturnType<typeof parseReadOnlyAuditArgs>;
  try {
    parsed = parseReadOnlyAuditArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }

  let usePostgres = false;
  try {
    usePostgres = isPostgresScriptStore(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }

  if (usePostgres) {
    let opened: ReturnType<typeof openScriptPgPool>;
    try {
      opened = openScriptPgPool(env);
    } catch (error) {
      console.error(
        redactPostgresSecrets(
          error instanceof Error ? error.message : String(error),
          env.POSTGRES_URL,
        ),
      );
      return 2;
    }
    console.error(
      `check-shop-now-page-readiness: target ${opened.target.label} (read-only)`,
    );
    try {
      const report = await loadShopNowPageReadinessPostgres(
        opened.pool,
        new Date(),
        env,
      );
      console.log(
        parsed.json
          ? JSON.stringify(shopNowPageReadinessJson(report), null, 2)
          : formatShopNowPageReadiness(report),
      );
      return 0;
    } catch (error) {
      console.error(
        `check-shop-now-page-readiness failed: ${redactPostgresSecrets(
          error instanceof Error ? error.message : String(error),
          opened.url,
        )}`,
      );
      return 1;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const uri = env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required (use a read-only user).');
    return 2;
  }
  const target = describeMongoTarget(uri);
  if (!target) {
    console.error(
      'MONGO_URI is not a mongodb:// or mongodb+srv:// URI this check can describe safely. Refusing to connect.',
    );
    return 2;
  }
  console.error(
    `check-shop-now-page-readiness: target ${target.hosts.join(',')}/${
      target.database ?? '(driver default)'
    } (read-only)`,
  );
  const restore = refuseShopNowReadinessWrites();
  let connection: mongoose.Connection | undefined;
  try {
    connection = await mongoose
      .createConnection(uri, SHOP_NOW_READINESS_CONNECTION)
      .asPromise();
    const report = await loadShopNowPageReadiness(
      readOnlyAuditDb(connection.db!, 120_000),
      new Date(),
      env,
    );
    console.log(
      parsed.json
        ? JSON.stringify(shopNowPageReadinessJson(report), null, 2)
        : formatShopNowPageReadiness(report),
    );
    return 0;
  } catch (error) {
    const e = error as { name?: string; message?: string; codeName?: string };
    const detail =
      typeof e?.codeName === 'string'
        ? `${e.name ?? 'Error'} ${e.codeName}`
        : `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}`;
    console.error(
      `check-shop-now-page-readiness failed: ${redactSecrets(detail, uri)}`,
    );
    return 1;
  } finally {
    restore();
    await connection?.close().catch(() => undefined);
  }
}

if (require.main === module) {
  void runShopNowPageReadinessCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
