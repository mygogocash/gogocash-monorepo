/**
 * READ-ONLY audit (#2229): usermycashbacks legacy population & credential audit.
 *
 * Inspects:
 * 1. Total records in `usermycashbacks`.
 * 2. Linked accounts in `users` (mycashback_linked_ids), #3180:
 *    - totalLinkedAccounts counts distinct accounts as the money-path
 *      resolver reads them. An ObjectId and its 24-hex string in any letter
 *      case are one account, and an element that is not a valid id is not
 *      counted.
 *    - linkedIdTypeDistribution counts how many held elements are each BSON
 *      type. A repeated element counts each time it is held, so this total
 *      can exceed totalLinkedAccounts. A non-zero `string` or `other` count
 *      means the uniq_user_mycashback_linked_id index, which compares BSON
 *      values, is not a complete one-owner guarantee for those elements.
 * 3. Distribution of `withdrawalPassword` formats (bcrypt, hash, plain, null)
 *    WITHOUT ever logging or exporting credential values.
 * 4. Balance holding distribution (how many hold nonzero balances vs empty).
 * 5. Distribution of `buyerToken` presence and format (#3027), classified
 *    inside Mongo so no token value ever reaches this process.
 * 6. Historical timestamps (newest vs oldest activity), only on request.
 *
 * Its output is the evidence for migration decision 4 (purge or exclude the
 * legacy credentials, docs/migration/zero-loss-plan.md §3.1), so the default
 * output, and `--json` in particular, follows the plan's §14.1 value-free
 * contract: counts keyed by a fixed vocabulary and nothing else. The four
 * timestamps are values, so they print only with `--include-date-range`, and
 * that output is labelled as not value-free: it is for the operator's own
 * terminal, never for tickets, the migration ledger or CI logs.
 *
 * Run:
 *   npm run audit:usermycashbacks-governance
 *   npm run audit:usermycashbacks-governance -- --json
 *   npm run audit:usermycashbacks-governance -- --include-date-range
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

type AuditDocument = Record<string, unknown>;

/**
 * The slice of the Mongo driver this audit uses, declared structurally so a
 * spec can pass an in-memory fake. A live `mongoose.mongo.Db` satisfies it.
 */
export interface GovernanceAuditCollection {
  countDocuments(filter?: AuditDocument): Promise<number>;
  aggregate(pipeline: AuditDocument[]): {
    toArray(): Promise<AuditDocument[]>;
  };
  find(
    filter: AuditDocument,
    options: { projection: AuditDocument },
  ): {
    sort(spec: Record<string, 1 | -1>): {
      limit(count: number): { toArray(): Promise<AuditDocument[]> };
    };
  };
}

export interface GovernanceAuditDb {
  collection(name: string): GovernanceAuditCollection;
}

/**
 * String formats `buyerToken` is classified into, tested in this order after
 * the type and emptiness checks.
 *
 * No code in this repository writes `buyerToken`: the values arrived with the
 * legacy MyCashBack partner platform, and the schema only declares the field.
 * The shapes are therefore format classes, not a guess at one generator, and
 * each is named by format, never by value. The answers they give decision 4:
 * whether the stored tokens are self-describing (a JWT carries claims that
 * may include personal data and an expiry), random secrets, or something
 * else entirely.
 *
 * The regexes run in Mongo (PCRE) as well as in specs (JavaScript). They use
 * only ASCII character classes and anchors, where the two engines agree. The
 * one divergence, PCRE `$` also matching before a final newline, is closed
 * by routing any string containing whitespace to `other` before these run.
 */
const BUYER_TOKEN_SHAPES = [
  {
    // A JWS compact serialisation: a base64url header that starts with `{"`
    // (`eyJ`), a payload and a possibly empty signature.
    bucket: 'jwt',
    pattern: '^eyJ[A-Za-z0-9_-]*\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*$',
  },
  {
    // An RFC 9562 UUID in its canonical hyphenated form.
    bucket: 'uuid',
    pattern:
      '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$',
  },
  {
    // The length of a Mongo ObjectId in hex, which would make the token an
    // identifier rather than a secret.
    bucket: 'hex_24',
    pattern: '^[0-9A-Fa-f]{24}$',
  },
  {
    // 16 random bytes in hex, or an MD5 digest.
    bucket: 'hex_32',
    pattern: '^[0-9A-Fa-f]{32}$',
  },
  {
    // 20 random bytes in hex, or a SHA-1 digest.
    bucket: 'hex_40',
    pattern: '^[0-9A-Fa-f]{40}$',
  },
  {
    // 32 random bytes in hex, or a SHA-256 digest.
    bucket: 'hex_64',
    pattern: '^[0-9A-Fa-f]{64}$',
  },
  {
    // Any other opaque bearer token: the RFC 6750 `b64token` character set.
    bucket: 'b64token',
    pattern: '^[A-Za-z0-9._~+/-]+=*$',
  },
] as const;

/** Any ASCII whitespace; such a token is never one of the shapes above. */
const WHITESPACE_PATTERN = '[\\t\\n\\v\\f\\r ]';

export const BUYER_TOKEN_BUCKETS = [
  'missing',
  'null',
  'empty',
  'non_string',
  ...BUYER_TOKEN_SHAPES.map((shape) => shape.bucket),
  'other',
] as const;

export type BuyerTokenBucket = (typeof BUYER_TOKEN_BUCKETS)[number];

export type BuyerTokenDistribution = Record<BuyerTokenBucket, number>;

/**
 * One pass that maps every document to exactly one bucket name and counts
 * them. `$switch` stops at the first true case, so the type checks guard
 * `$regexMatch`, which aborts the aggregation on a non-string input, and the
 * buckets partition the collection by construction.
 */
function buyerTokenBucketPipeline(): AuditDocument[] {
  const type = { $type: '$buyerToken' };
  return [
    {
      $group: {
        _id: {
          $switch: {
            branches: [
              { case: { $eq: [type, 'missing'] }, then: 'missing' },
              { case: { $eq: [type, 'null'] }, then: 'null' },
              { case: { $ne: [type, 'string'] }, then: 'non_string' },
              { case: { $eq: ['$buyerToken', ''] }, then: 'empty' },
              {
                case: {
                  $regexMatch: {
                    input: '$buyerToken',
                    regex: WHITESPACE_PATTERN,
                  },
                },
                then: 'other',
              },
              ...BUYER_TOKEN_SHAPES.map((shape) => ({
                case: {
                  $regexMatch: { input: '$buyerToken', regex: shape.pattern },
                },
                then: shape.bucket,
              })),
            ],
            default: 'other',
          },
        },
        count: { $sum: 1 },
      },
    },
  ];
}

function toBuyerTokenDistribution(
  groups: readonly AuditDocument[],
): BuyerTokenDistribution {
  const distribution = Object.fromEntries(
    BUYER_TOKEN_BUCKETS.map((bucket) => [bucket, 0]),
  ) as BuyerTokenDistribution;
  for (const group of groups) {
    const bucket = group._id;
    if (
      typeof bucket !== 'string' ||
      !(BUYER_TOKEN_BUCKETS as readonly string[]).includes(bucket)
    ) {
      // The pipeline emits only bucket names, so anything else means it and
      // the bucket list have drifted apart. Fail rather than print a key
      // that might be a value.
      throw new Error('buyerToken classification returned an unknown bucket');
    }
    distribution[bucket as BuyerTokenBucket] += Number(group.count);
  }
  return distribution;
}

/**
 * BSON types of the elements held in `users.mycashback_linked_ids` (#3180),
 * in report order. Each held element counts once, repeats included. The
 * schema types the field `[ObjectId]`; every type other than the three named
 * ones is counted as `other`.
 */
export const LINKED_ID_TYPES = ['objectId', 'string', 'null', 'other'] as const;

export type LinkedIdTypeDistribution = Record<
  (typeof LINKED_ID_TYPES)[number],
  number
>;

/** Maps `$type` groups (type names and counts only) to the fixed keys. */
function toLinkedIdTypeDistribution(
  groups: readonly AuditDocument[],
): LinkedIdTypeDistribution {
  const distribution: LinkedIdTypeDistribution = {
    objectId: 0,
    string: 0,
    null: 0,
    other: 0,
  };
  for (const group of groups) {
    const type = group._id;
    const key =
      type === 'objectId' || type === 'string' || type === 'null'
        ? type
        : 'other';
    distribution[key] += Number(group.count);
  }
  return distribution;
}

export interface MyCashbackGovernanceSummary {
  totalRecords: number;
  /**
   * Distinct accounts held by users, on the canonical ObjectId the resolver
   * uses; elements that are not a valid id are not counted (#3180).
   */
  totalLinkedAccounts: number;
  unlinkedRecords: number;
  linkedIdTypeDistribution: LinkedIdTypeDistribution;
  withdrawalPasswordDistribution: {
    nullOrEmpty: number;
    bcryptHash: number;
    shaOrMd5: number;
    otherString: number;
  };
  buyerTokenDistribution: BuyerTokenDistribution;
  balanceDistribution: {
    positiveBalanceCount: number;
    zeroOrEmptyBalanceCount: number;
  };
  /** Present only when the run asked for the date range. Not value-free. */
  timestamps?: {
    oldestCreatedAt?: Date | null;
    newestCreatedAt?: Date | null;
    oldestUpdatedAt?: Date | null;
    newestUpdatedAt?: Date | null;
  };
}

export interface GovernanceAuditRunOptions {
  /** Read the oldest and newest createdAt/updatedAt. Off by default. */
  includeDateRange?: boolean;
}

export async function runMyCashbackGovernanceAudit(
  db: GovernanceAuditDb,
  options: GovernanceAuditRunOptions = {},
): Promise<MyCashbackGovernanceSummary> {
  const collection = db.collection('usermycashbacks');
  const usersCollection = db.collection('users');

  const totalRecords = await collection.countDocuments();

  // Linked accounts, counted as resolveLinkedMyCashbackIds reads them (#3180):
  // an ObjectId and its 24-hex string in any letter case convert to one
  // ObjectId, so an account held twice (by one user or two, in any of those
  // representations) counts once. An element that does not convert is not an
  // account. Only the count leaves Mongo.
  const linkedIdStages = [
    { $match: { mycashback_linked_ids: { $exists: true, $ne: [] } } },
    { $unwind: '$mycashback_linked_ids' },
  ];
  const linkedAgg = await usersCollection
    .aggregate([
      ...linkedIdStages,
      {
        $group: {
          _id: {
            $convert: {
              input: '$mycashback_linked_ids',
              to: 'objectId',
              onError: null,
              onNull: null,
            },
          },
        },
      },
      { $match: { _id: { $ne: null } } },
      { $group: { _id: null, count: { $sum: 1 } } },
    ])
    .toArray();
  const totalLinkedAccounts = Number(linkedAgg[0]?.count ?? 0);
  const unlinkedRecords = Math.max(0, totalRecords - totalLinkedAccounts);

  // The BSON type of every held link element, as type names and counts only.
  // A repeated element counts each time it is held.
  const linkedIdTypeDistribution = toLinkedIdTypeDistribution(
    await usersCollection
      .aggregate([
        ...linkedIdStages,
        {
          $group: {
            _id: { $type: '$mycashback_linked_ids' },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray(),
  );

  // Credential format audit: sample patterns without pulling passwords into memory
  const nullOrEmpty = await collection.countDocuments({
    $or: [
      { withdrawalPassword: { $exists: false } },
      { withdrawalPassword: null },
      { withdrawalPassword: '' },
    ],
  });

  const bcryptHash = await collection.countDocuments({
    withdrawalPassword: { $regex: '^\\$2[aby]\\$' },
  });

  const shaOrMd5 = await collection.countDocuments({
    withdrawalPassword: {
      $regex: '^[a-fA-F0-9]{32,64}$',
    },
  });

  const otherString = Math.max(
    0,
    totalRecords - nullOrEmpty - bcryptHash - shaOrMd5,
  );

  // buyerToken audit: the classification runs server-side, so only bucket
  // names and counts come back.
  const buyerTokenDistribution = toBuyerTokenDistribution(
    await collection.aggregate(buyerTokenBucketPipeline()).toArray(),
  );

  // Balance distribution
  const positiveBalanceCount = await collection.countDocuments({
    'balance.amount': { $gt: 0 },
  });
  const zeroOrEmptyBalanceCount = Math.max(
    0,
    totalRecords - positiveBalanceCount,
  );

  const summary: MyCashbackGovernanceSummary = {
    totalRecords,
    totalLinkedAccounts,
    unlinkedRecords,
    linkedIdTypeDistribution,
    withdrawalPasswordDistribution: {
      nullOrEmpty,
      bcryptHash,
      shaOrMd5,
      otherString,
    },
    buyerTokenDistribution,
    balanceDistribution: {
      positiveBalanceCount,
      zeroOrEmptyBalanceCount,
    },
  };

  if (!options.includeDateRange) return summary;

  // Timestamp bounds
  const newestCreated = await collection
    .find({}, { projection: { createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(1)
    .toArray();
  const oldestCreated = await collection
    .find({}, { projection: { createdAt: 1 } })
    .sort({ createdAt: 1 })
    .limit(1)
    .toArray();

  const newestUpdated = await collection
    .find({}, { projection: { updatedAt: 1 } })
    .sort({ updatedAt: -1 })
    .limit(1)
    .toArray();
  const oldestUpdated = await collection
    .find({}, { projection: { updatedAt: 1 } })
    .sort({ updatedAt: 1 })
    .limit(1)
    .toArray();

  summary.timestamps = {
    oldestCreatedAt: (oldestCreated[0]?.createdAt as Date) ?? null,
    newestCreatedAt: (newestCreated[0]?.createdAt as Date) ?? null,
    oldestUpdatedAt: (oldestUpdated[0]?.updatedAt as Date) ?? null,
    newestUpdatedAt: (newestUpdated[0]?.updatedAt as Date) ?? null,
  };
  return summary;
}

export interface GovernanceAuditOptions {
  json: boolean;
  includeDateRange: boolean;
}

export function parseGovernanceAuditOptions(
  argv: readonly string[],
): GovernanceAuditOptions {
  return {
    json: argv.includes('--json'),
    includeDateRange: argv.includes('--include-date-range'),
  };
}

/** Labels every output that carries the date range. */
const DATE_RANGE_NOTICE =
  'NOT value-free (plan §14.1): --include-date-range adds raw timestamps. ' +
  'Operator use only; never paste this output into tickets, the migration ledger or CI logs.';

/**
 * The `--json` payload. Without the date range it holds only counts under
 * fixed keys; with it, the timestamps come with an explicit label.
 */
export function governanceAuditJsonPayload(
  summary: MyCashbackGovernanceSummary,
  options: Pick<GovernanceAuditOptions, 'includeDateRange'>,
): Record<string, unknown> {
  const { timestamps, ...counts } = summary;
  if (!options.includeDateRange) return counts;
  return {
    ...counts,
    valueFree: false,
    notice: DATE_RANGE_NOTICE,
    timestamps: timestamps ?? {},
  };
}

export function renderGovernanceAudit(
  summary: MyCashbackGovernanceSummary,
  options: GovernanceAuditOptions,
): string {
  if (options.json) {
    return JSON.stringify(
      governanceAuditJsonPayload(summary, options),
      null,
      2,
    );
  }
  const buyerTokenLines = BUYER_TOKEN_BUCKETS.map(
    (bucket) =>
      `${`${bucket}:`.padEnd(34)}${summary.buyerTokenDistribution[bucket].toLocaleString()}`,
  );
  buyerTokenLines[buyerTokenLines.length - 1] += '\n';
  const linkedIdTypeLines = LINKED_ID_TYPES.map(
    (type) =>
      `${`${type}:`.padEnd(34)}${summary.linkedIdTypeDistribution[type].toLocaleString()}`,
  );
  linkedIdTypeLines[linkedIdTypeLines.length - 1] += '\n';
  const lines = [
    '\n=== usermycashbacks Governance Audit (#2229) ===\n',
    `Total Records in Collection:      ${summary.totalRecords.toLocaleString()}`,
    `Active Linked Accounts in Users:  ${summary.totalLinkedAccounts.toLocaleString()}`,
    `Unlinked Legacy Records:          ${summary.unlinkedRecords.toLocaleString()}\n`,
    '--- Link Representation (#3180) ---',
    ...linkedIdTypeLines,
    '--- Withdrawal Password Posture ---',
    `Null / Empty / Unset:             ${summary.withdrawalPasswordDistribution.nullOrEmpty.toLocaleString()}`,
    `Bcrypt Hash ($2a/$2b):            ${summary.withdrawalPasswordDistribution.bcryptHash.toLocaleString()}`,
    `SHA / MD5 Hex String:             ${summary.withdrawalPasswordDistribution.shaOrMd5.toLocaleString()}`,
    `Other Format / Plaintext:         ${summary.withdrawalPasswordDistribution.otherString.toLocaleString()}\n`,
    '--- Buyer Token Posture ---',
    ...buyerTokenLines,
    '--- Balance Posture ---',
    `Positive Balance (> 0):           ${summary.balanceDistribution.positiveBalanceCount.toLocaleString()}`,
    `Zero / Empty Balance:             ${summary.balanceDistribution.zeroOrEmptyBalanceCount.toLocaleString()}\n`,
  ];
  if (options.includeDateRange) {
    const range = summary.timestamps ?? {};
    lines.push(
      '--- Timestamps (NOT value-free: operator use only) ---',
      DATE_RANGE_NOTICE,
      `Created Range:                    ${range.oldestCreatedAt?.toISOString() ?? 'N/A'} .. ${range.newestCreatedAt?.toISOString() ?? 'N/A'}`,
      `Updated Range:                    ${range.oldestUpdatedAt?.toISOString() ?? 'N/A'} .. ${range.newestUpdatedAt?.toISOString() ?? 'N/A'}\n`,
    );
  }
  return lines.join('\n');
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required to run the governance audit.');
    process.exit(1);
  }

  const options = parseGovernanceAuditOptions(process.argv.slice(2));
  if (options.includeDateRange) {
    // stderr, so a `--json` stdout stays parseable while the warning is seen.
    console.error(`warning: ${DATE_RANGE_NOTICE}`);
  }
  const conn = await mongoose
    .createConnection(
      uri,
      scriptMongoAppNameOption('audit-usermycashbacks-governance'),
    )
    .asPromise();
  try {
    const summary = await runMyCashbackGovernanceAudit(conn.db!, {
      includeDateRange: options.includeDateRange,
    });
    console.log(renderGovernanceAudit(summary, options));
  } finally {
    await conn.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Audit failed:', err);
    process.exit(1);
  });
}
