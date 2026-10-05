/**
 * READ-ONLY sizing audit for the consent link gap (#1944).
 *
 * WHY THIS EXISTS: the suppression counter from #1465 showed ~47,000
 * `conversion_recorded` events dropped in 7 days with
 * `deny_reason=missing_link_row` — 78% of all suppressions. That reason means
 * a consent decision EXISTS but carries no `(consentId, userId)` association,
 * so a member who consented is still gated as if they had not.
 *
 * Before writing anything to a consent collection, the affected population has
 * to be measured. This script answers exactly one question: how many members
 * hold a consent decision with no `ACCOUNT_LINK` identity row, and does that
 * population plausibly explain the suppression volume?
 *
 * Opens no write path: `find` + `aggregate` + `countDocuments` only, no
 * --apply. Repairing the link is `npm run backfill:consent-link-gap:dry`
 * first (`linkConsentToUser` / the same deterministic `accountLinkObjectId`)
 * — deliberately NOT called here.
 *
 * PDPA: consent rows are the record of what a member agreed to. This prints NO
 * consentId, NO userId, and no purpose payloads — only counts, and masked id
 * suffixes so an operator can look a row up without this output carrying the
 * identifiers. Same discipline as the runtime shadow logger and
 * `audit-payout-identifier-validation.ts`.
 *
 * Reading the result:
 *   earning_members_without_account_link == 0
 *     -> NO GAP; missing_link_row has another cause.
 *   unlinked_imported_buyer_floor ≈ leftover, unlinked_app_residue == 0
 *     -> close this; fail-closed is correct for imported buyers.
 *   unlinked_app_residue > 0
 *     -> real leftover; those should heal on next session.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:consent-link-gap
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

const ACCOUNT_LINK = 'ACCOUNT_LINK';

/** Last 6 of the id — enough to look up, not enough to identify. */
export function maskConsentAuditId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

export type UnlinkedEarnerFlags = {
  hasMycashbackLink: boolean;
};

export type UnlinkedEarnerSplit = {
  imported_buyer_floor: number;
  app_session_residue: number;
};

/**
 * Split leftover earners so the close criterion is a count, not a guess.
 * A MyCashback-linked account with no ACCOUNT_LINK is the import floor —
 * there is no honest consentId to mint. Everyone else is an app member
 * who should heal on the next refresh.
 */
export function splitUnlinkedEarners(
  flags: readonly UnlinkedEarnerFlags[],
): UnlinkedEarnerSplit {
  let imported_buyer_floor = 0;
  let app_session_residue = 0;
  for (const row of flags) {
    if (row.hasMycashbackLink) {
      imported_buyer_floor += 1;
    } else {
      app_session_residue += 1;
    }
  }
  return { imported_buyer_floor, app_session_residue };
}

function hasMycashbackLink(ids: unknown): boolean {
  return Array.isArray(ids) && ids.length > 0;
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('audit-consent-link-gap'),
  );
  try {
    const consents = mongoose.connection.db.collection('pdpa-consent');

    const totalRows = await consents.countDocuments();
    const accountLinkRows = await consents.countDocuments({
      method: ACCOUNT_LINK,
    });

    // Decision rows are everything that is not the identity-plumbing row.
    const decisionRows = await consents.countDocuments({
      method: { $ne: ACCOUNT_LINK },
    });
    // A decision row that never carried a userId is the anonymous pre-login
    // case — expected, and NOT part of the gap.
    const decisionRowsWithoutUserId = await consents.countDocuments({
      method: { $ne: ACCOUNT_LINK },
      $or: [{ userId: { $exists: false } }, { userId: null }],
    });

    // Users who hold a decision, and users who hold an ACCOUNT_LINK.
    const usersWithDecision = (await consents
      .aggregate([
        { $match: { method: { $ne: ACCOUNT_LINK }, userId: { $ne: null } } },
        { $group: { _id: '$userId' } },
      ])
      .toArray()) as { _id: unknown }[];
    const usersWithLink = (await consents
      .aggregate([
        { $match: { method: ACCOUNT_LINK, userId: { $ne: null } } },
        { $group: { _id: '$userId' } },
      ])
      .toArray()) as { _id: unknown }[];

    const linkedSet = new Set(usersWithLink.map((row) => String(row._id)));

    // THE REAL QUESTION.
    //
    // Decision rows are anonymous BY DESIGN — `consentId` is the primary key
    // and `userId` is absent until an ACCOUNT_LINK row associates them. So
    // "decision rows missing a userId" is not a defect and measures nothing.
    // `missing_link_row` fires when a userId lookup finds no ACCOUNT_LINK row,
    // which means the population that matters is members who ARE active but
    // hold no link — measurable only against the users and conversions
    // collections, not within pdpa-consent.
    const users = mongoose.connection.db.collection('users');
    const conversions = mongoose.connection.db.collection('conversions');

    const totalUsers = await users.countDocuments();
    const usersWithConversion: { _id: unknown }[] = (await conversions
      .aggregate([
        { $match: { user_id: { $ne: null } } },
        { $group: { _id: '$user_id' } },
      ])
      .toArray()) as { _id: unknown }[];

    const earningMembersWithoutLink = usersWithConversion.filter(
      (row) => !linkedSet.has(String(row._id)),
    );

    const unlinkedRawIds = earningMembersWithoutLink.map((row) => row._id);
    const unlinkedObjectIds = unlinkedRawIds
      .filter((id) => mongoose.Types.ObjectId.isValid(String(id)))
      .map((id) => new mongoose.Types.ObjectId(String(id)));

    const unlinkedUserDocs = unlinkedObjectIds.length
      ? ((await users
          .find(
            { _id: { $in: unlinkedObjectIds } },
            { projection: { mycashback_linked_ids: 1 } },
          )
          .toArray()) as { mycashback_linked_ids?: unknown }[])
      : [];

    const foundSplit = splitUnlinkedEarners(
      unlinkedUserDocs.map((row) => ({
        hasMycashbackLink: hasMycashbackLink(row.mycashback_linked_ids),
      })),
    );
    // Users deleted after they earned still count as residue — do not
    // pretend the missing docs are the import floor.
    const split: UnlinkedEarnerSplit = {
      imported_buyer_floor: foundSplit.imported_buyer_floor,
      app_session_residue:
        foundSplit.app_session_residue +
        Math.max(0, earningMembersWithoutLink.length - unlinkedUserDocs.length),
    };

    const conversionRowsForUnlinked =
      unlinkedRawIds.length === 0
        ? 0
        : await conversions.countDocuments({
            user_id: { $in: unlinkedRawIds },
          });

    const verdict =
      earningMembersWithoutLink.length === 0
        ? 'NO GAP: every earning member has an ACCOUNT_LINK row. missing_link_row has another cause.'
        : split.app_session_residue === 0
          ? `IMPORT FLOOR: ${split.imported_buyer_floor} unlinked earner(s) are MyCashback-linked imports with no app consent trail. Fail-closed is correct — close #1944.`
          : `LINK GAP: ${earningMembersWithoutLink.length} of ${usersWithConversion.length} earning member(s) have no ACCOUNT_LINK row (${split.imported_buyer_floor} imported-buyer floor, ${split.app_session_residue} app residue). Residue should heal on the next session. Do not backfill a consentId that was never stored.`;

    console.log(
      JSON.stringify(
        {
          collection: 'pdpa-consent',
          total_rows: totalRows,
          decision_rows: decisionRows,
          account_link_rows: accountLinkRows,
          anonymous_decision_rows: decisionRowsWithoutUserId,
          distinct_users_with_decision: usersWithDecision.length,
          distinct_users_with_account_link: usersWithLink.length,
          decision_rows_carrying_a_user_id: usersWithDecision.length,
          total_users: totalUsers,
          members_with_a_conversion: usersWithConversion.length,
          earning_members_without_account_link:
            earningMembersWithoutLink.length,
          unlinked_imported_buyer_floor: split.imported_buyer_floor,
          unlinked_app_residue: split.app_session_residue,
          conversion_rows_for_unlinked_earners: conversionRowsForUnlinked,
          // Masked only — look the row up by id, never from this output.
          sample_unlinked_earner_refs: earningMembersWithoutLink
            .slice(0, 20)
            .map((row) => maskConsentAuditId(row._id)),
          verdict,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
