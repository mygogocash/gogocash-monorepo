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
 *   linked_users == distinct_users_with_decision -> no gap; look elsewhere.
 *   unlinked_users large                         -> the backfill population,
 *                                                   and the expected drop in
 *                                                   `missing_link_row` once
 *                                                   repaired.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:consent-link-gap
 */

import 'dotenv/config';
import mongoose from 'mongoose';

const ACCOUNT_LINK = 'ACCOUNT_LINK';

/** Last 6 of the id — enough to look up, not enough to identify. */
function maskId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  await mongoose.connect(uri);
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
          // Masked only — look the row up by id, never from this output.
          sample_unlinked_earner_refs: earningMembersWithoutLink
            .slice(0, 20)
            .map((row) => maskId(row._id)),
          verdict:
            earningMembersWithoutLink.length === 0
              ? 'NO GAP: every earning member has an ACCOUNT_LINK row. missing_link_row has another cause.'
              : `LINK GAP: ${earningMembersWithoutLink.length} of ${usersWithConversion.length} earning member(s) have no ACCOUNT_LINK row, so their money-path events are gated as unconsented. Note decision rows are anonymous by design — there is no userId on them to backfill FROM, so the repair is to mint the link (linkConsentToUser) where a consentId association can be established, NOT to copy a userId that was never stored.`,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
