/**
 * #1944: mint the missing ACCOUNT_LINK identity for members whose consent
 * decision already carries both ids.
 *
 * WHY THIS EXISTS: the suppression counter from #1465 showed ~47,000
 * `conversion_recorded` events dropped in 7 days with
 * `deny_reason=missing_link_row`. That reason means a consent decision exists
 * but no `(consentId, userId)` ACCOUNT_LINK row, so a member who consented is
 * still gated as if they had not. Conversion ingest is userId-only (no HTTP
 * header), so the #1465 bridge never finds the anonymous install.
 *
 * WHAT THIS TOUCHES: decision rows (`method != ACCOUNT_LINK`) that already
 * store a usable consentId AND a usable userId, with no matching ACCOUNT_LINK.
 * The write is the same idempotent upsert `linkConsentToUser` uses — same
 * deterministic `_id`, same purposes payload. It does not rewrite decisions
 * and does not invent a consentId for anonymous rows.
 *
 * WHAT IT DELIBERATELY DOES NOT TOUCH: anonymous decisions (no userId). There
 * is no safe automated association for those — guessing which install belongs
 * to which member would be a PDPA identity forge. Those stay on the
 * login/refresh heal path (#1762).
 *
 * PDPA: no consentId or userId is printed. Output is counts plus masked last-6
 * `_id` suffixes, matching `audit-consent-link-gap.ts`.
 *
 * Usage:
 *   MONGO_URI='<uri>' npm run backfill:consent-link-gap:dry
 *   MONGO_URI='<uri>' npm run backfill:consent-link-gap:apply
 *
 * Default is a dry run. `--dry-run` beats `--apply`.
 */

import 'dotenv/config';
import mongoose, { Types } from 'mongoose';

import {
  ACCOUNT_LINK_METHOD,
  accountLinkObjectId,
  isUsableConsentId,
  isUsableUserId,
} from '../src/pdpa/account-link-identity';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export { accountLinkObjectId } from '../src/pdpa/account-link-identity';

export type ConsentLinkBackfillOptions = { apply: boolean };

export function parseConsentLinkBackfillOptions(
  argv: readonly string[],
): ConsentLinkBackfillOptions {
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

export type StoredConsentRow = {
  _id: unknown;
  consentId?: unknown;
  userId?: unknown;
  method?: unknown;
};

export type ConsentLinkBackfillAction =
  | 'link'
  | 'skip_already_linked'
  | 'skip_invalid';

export type ConsentLinkBackfillEntry = {
  ref: string;
  action: ConsentLinkBackfillAction;
};

export type ConsentLinkBackfillPair = {
  consentId: string;
  userId: string;
};

export type ConsentLinkBackfillPlan = {
  scanned: number;
  anonymousDecisions: number;
  entries: ConsentLinkBackfillEntry[];
  pairs: ConsentLinkBackfillPair[];
};

function maskId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

function pairKey(consentId: string, userId: string): string {
  return `${new Types.ObjectId(userId).toHexString()}\0${consentId}`;
}

/**
 * Pure planner. Decisions with both ids and no ACCOUNT_LINK become `link`.
 * Anonymous decisions are counted, never associated. Already-linked pairs are
 * skipped so a second run is a no-op.
 */
export function planConsentLinkBackfill(
  rows: readonly StoredConsentRow[],
): ConsentLinkBackfillPlan {
  const linked = new Set<string>();
  for (const row of rows) {
    if (row.method !== ACCOUNT_LINK_METHOD) continue;
    if (!isUsableConsentId(row.consentId) || !isUsableUserId(row.userId)) {
      continue;
    }
    linked.add(pairKey(row.consentId.trim(), String(row.userId)));
  }

  const entries: ConsentLinkBackfillEntry[] = [];
  const pairs: ConsentLinkBackfillPair[] = [];
  let scanned = 0;
  let anonymousDecisions = 0;

  for (const row of rows) {
    if (row.method === ACCOUNT_LINK_METHOD) continue;
    scanned += 1;

    if (row.userId == null || row.userId === '') {
      anonymousDecisions += 1;
      continue;
    }

    if (!isUsableConsentId(row.consentId) || !isUsableUserId(row.userId)) {
      entries.push({ ref: maskId(row._id), action: 'skip_invalid' });
      continue;
    }

    const consentId = row.consentId.trim();
    const userId = new Types.ObjectId(String(row.userId)).toHexString();
    const key = pairKey(consentId, userId);
    if (linked.has(key)) {
      entries.push({ ref: maskId(row._id), action: 'skip_already_linked' });
      continue;
    }

    linked.add(key);
    entries.push({ ref: maskId(row._id), action: 'link' });
    pairs.push({ consentId, userId });
  }

  return { scanned, anonymousDecisions, entries, pairs };
}

async function main(): Promise<void> {
  const { apply } = parseConsentLinkBackfillOptions(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('backfill-consent-link-gap'),
  );
  try {
    const consents = mongoose.connection.db.collection('pdpa-consent');
    const rows = (await consents
      .find(
        {},
        { projection: { consentId: 1, userId: 1, method: 1 } },
      )
      .toArray()) as StoredConsentRow[];

    const plan = planConsentLinkBackfill(rows);
    const counts = {
      link: plan.entries.filter((entry) => entry.action === 'link').length,
      skip_already_linked: plan.entries.filter(
        (entry) => entry.action === 'skip_already_linked',
      ).length,
      skip_invalid: plan.entries.filter(
        (entry) => entry.action === 'skip_invalid',
      ).length,
    };

    console.log(
      JSON.stringify(
        {
          collection: 'pdpa-consent',
          apply,
          scanned: plan.scanned,
          anonymous_decisions: plan.anonymousDecisions,
          ...counts,
          sample_link_refs: plan.entries
            .filter((entry) => entry.action === 'link')
            .slice(0, 20)
            .map((entry) => entry.ref),
        },
        null,
        2,
      ),
    );

    if (!apply) {
      console.log('[backfill-consent-link-gap] dry run — nothing written');
      return;
    }

    let written = 0;
    for (const pair of plan.pairs) {
      const identity = {
        consentId: pair.consentId,
        userId: new Types.ObjectId(pair.userId),
        method: ACCOUNT_LINK_METHOD,
      };
      const result = await consents.updateOne(
        identity,
        {
          $setOnInsert: {
            _id: accountLinkObjectId(pair.consentId, pair.userId),
            ...identity,
            purposes: [{ purposeCode: ACCOUNT_LINK_METHOD, granted: true }],
          },
        },
        { upsert: true },
      );
      if (result.upsertedCount > 0 || result.modifiedCount > 0) {
        written += 1;
      } else if (result.matchedCount > 0) {
        written += 1;
      }
    }

    console.log(
      `[backfill-consent-link-gap] applied — ${written} of ${plan.pairs.length} planned pairs present`,
    );
    console.log(
      'Verify: npm run audit:consent-link-gap — earning_members_without_account_link should drop for this population.',
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[backfill-consent-link-gap]', error);
    process.exitCode = 1;
  });
}
