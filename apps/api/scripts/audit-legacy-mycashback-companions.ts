/**
 * READ-ONLY audit (#810): the legacy MyCashback "companion" withdraw rows.
 *
 * Why these rows need adjudicating before any MyCashback link can be created:
 *
 * `buildAutoMyCashbackWithdrawFields` writes a companion withdraw row stamped
 * with `mycashback_id`, debiting `min(requested, snapshot.available)`. But
 * MyCashback has never funded a payout: `netTotalThb = totalPayoutTHB`
 * (withdraw.service.ts) and the MCB-inclusive totals have been commented out the
 * entire time. So each companion subtracted MyCashback balance for a payout that
 * came wholly out of the GoGoCash ledger — a debit with no matching credit.
 *
 * The rows predate #831, when a phone-then-email heuristic (not an explicit
 * link) decided WHICH MyCashback accounts got stamped. Settlement
 * (`checkWithdrawMyCashback`) deducts rows whose `mycashback_id` intersects the
 * caller's linked ids, with status in approved/pending/paid.
 *
 * They are inert only while nobody is linked: with an empty link set the
 * `$in` matches nothing. That is sequencing, not safety. The first customer to
 * complete a link inherits their share as an invisible subtraction — invisible
 * because `normalizeCheckWithdrawResponse` (apps/app) strips `MCBCashback`
 * before the wallet ever sees it.
 *
 * This script only reports. It writes nothing, and there is deliberately no
 * `--apply`: what happens to these rows is an operator decision per row, not a
 * blanket migration.
 *
 * Run:
 *   npm run audit:mycashback-companions            # table
 *   npm run audit:mycashback-companions -- --json  # machine-readable
 *   npm run audit:mycashback-companions -- --csv   # adjudication sheet
 * Reads MONGO_URI from the environment.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import {
  resolveLinkedMyCashbackIds,
  type MyCashbackLinkableUser,
} from '../src/user/mycashback-link';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/** Companion rows are exactly those carrying a non-empty `mycashback_id`. */
const COMPANION_FILTER = {
  mycashback_id: { $exists: true, $ne: [] },
} as const;

/** The statuses `checkWithdrawMyCashback` actually deducts. */
const SETTLING_STATUSES = ['approved', 'pending', 'paid'];

function maskPhone(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  return raw.length < 5 ? '****' : `***${raw.slice(-4)}`;
}

function maskEmail(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  const at = raw.indexOf('@');
  return at < 1 ? '***' : `${raw[0]}***${raw.slice(at)}`;
}

function tail(value: unknown): string {
  return String(value ?? '').slice(-8);
}

/**
 * The `user_linked_count` column for one user document: the accounts
 * settlement would see, read through the money-path resolver (#3180). A raw
 * array length would count one account once per representation, and would
 * count elements the resolver drops.
 */
export function userLinkedCount(user: {
  mycashback_linked_ids?: unknown[] | null;
}): number {
  return resolveLinkedMyCashbackIds(user as MyCashbackLinkableUser).length;
}

function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  return /[",\n]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
}

async function main() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  const asJson = process.argv.includes('--json');
  const asCsv = process.argv.includes('--csv');

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('audit-legacy-mycashback-companions'),
  );
  const db = mongoose.connection.db;
  if (!db) {
    console.error('No database handle after connect. Aborting.');
    process.exit(1);
  }

  const withdraws = await db
    .collection('withdraws')
    .find(COMPANION_FILTER)
    .sort({ createdAt: 1 })
    .toArray();

  // #832's lesson: never let an empty scan read as a clean audit. Report the
  // denominator so "0 companions" is distinguishable from "queried nothing".
  const totalWithdraws = await db.collection('withdraws').countDocuments({});
  if (withdraws.length === 0) {
    console.log(
      `[audit-legacy-mycashback-companions] 0 companion rows among ${totalWithdraws} withdraws. ` +
        (totalWithdraws === 0
          ? 'The withdraws collection is EMPTY — this is not evidence of a clean ledger.'
          : 'Nothing to adjudicate.'),
    );
    await mongoose.disconnect();
    return;
  }

  const userIds = [...new Set(withdraws.map((row) => String(row.user_id)))];
  const users = await db
    .collection('users')
    .find({
      _id: { $in: userIds.map((id) => new mongoose.Types.ObjectId(id)) },
    })
    .project({
      email: 1,
      mobile: 1,
      verified_phone_e164: 1,
      mycashback_linked_ids: 1,
    })
    .toArray();
  const usersById = new Map(users.map((user) => [String(user._id), user]));

  const accountIds = [
    ...new Set(
      withdraws.flatMap((row) =>
        ((row.mycashback_id as unknown[]) ?? []).map((id) => String(id)),
      ),
    ),
  ];
  const accounts = await db
    .collection('usermycashbacks')
    .find({
      _id: { $in: accountIds.map((id) => new mongoose.Types.ObjectId(id)) },
    })
    .project({ phoneNumber: 1, email: 1, balance: 1, buyerId: 1 })
    .toArray();
  const accountsById = new Map(accounts.map((doc) => [String(doc._id), doc]));

  const rows = withdraws.map((row) => {
    const user = usersById.get(String(row.user_id)) ?? {};
    const stamped = ((row.mycashback_id as unknown[]) ?? []).map((id) => {
      const account = accountsById.get(String(id));
      return {
        accountIdTail: tail(id),
        // A stamped account that no longer exists is the strongest signal the
        // attribution was wrong; surface it rather than rendering a blank row.
        found: Boolean(account),
        phone: maskPhone(account?.phoneNumber),
        email: maskEmail(account?.email),
        balance:
          (
            account?.balance as
              { amount?: number; currency?: string }[] | undefined
          )
            ?.map((entry) => `${entry.amount ?? 0}${entry.currency ?? 'THB'}`)
            .join('/') ?? '',
      };
    });
    return {
      withdrawIdTail: tail(row._id),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt.toISOString().slice(0, 10)
          : String(row.createdAt ?? ''),
      status: String(row.status ?? ''),
      settles: SETTLING_STATUSES.includes(String(row.status ?? '')),
      debit: Number(row.amount_net) || 0,
      currency: String(row.currency ?? 'THB'),
      userIdTail: tail(row.user_id),
      userPhone: maskPhone((user as { mobile?: string }).mobile),
      userVerifiedPhone: maskPhone(
        (user as { verified_phone_e164?: string }).verified_phone_e164,
      ),
      userEmail: maskEmail((user as { email?: string }).email),
      userLinkedCount: userLinkedCount(user),
      accounts: stamped,
    };
  });

  const settling = rows.filter((row) => row.settles);
  const summary = {
    withdrawsTotal: totalWithdraws,
    companions: rows.length,
    companionsThatWouldSettle: settling.length,
    debitTHB:
      Math.round(settling.reduce((sum, row) => sum + row.debit, 0) * 100) / 100,
    distinctUsers: userIds.length,
    distinctAccounts: accountIds.length,
    accountsNotFound: accountIds.filter((id) => !accountsById.has(id)).length,
    usersAlreadyLinked: rows.filter((row) => row.userLinkedCount > 0).length,
    multiAccountStamps: rows.filter((row) => row.accounts.length > 1).length,
  };

  if (asJson) {
    console.log(JSON.stringify({ summary, rows }, null, 2));
  } else if (asCsv) {
    const header = [
      'withdraw_id_tail',
      'created',
      'status',
      'settles',
      'debit',
      'currency',
      'user_id_tail',
      'user_phone',
      'user_verified_phone',
      'user_email',
      'user_linked_count',
      'mcb_account_tail',
      'mcb_account_found',
      'mcb_phone',
      'mcb_email',
      'mcb_current_balance',
      'DECISION_void_or_keep',
      'operator_note',
    ];
    const lines = [header.join(',')];
    for (const row of rows) {
      row.accounts.forEach((account, index) => {
        lines.push(
          [
            row.withdrawIdTail,
            row.createdAt,
            row.status,
            row.settles,
            // The debit belongs to the withdraw, not to each stamped account —
            // repeating it per account would triple-count the 11 multi-account rows.
            index === 0 ? row.debit : '',
            index === 0 ? row.currency : '',
            row.userIdTail,
            row.userPhone,
            row.userVerifiedPhone || '(none)',
            row.userEmail,
            row.userLinkedCount,
            account.accountIdTail,
            account.found,
            account.phone,
            account.email,
            account.balance,
            '',
            '',
          ]
            .map(csvCell)
            .join(','),
        );
      });
    }
    console.log(lines.join('\n'));
  } else {
    console.log('[audit-legacy-mycashback-companions]');
    for (const [key, value] of Object.entries(summary)) {
      console.log(`  ${key}: ${value}`);
    }
    console.log('');
    for (const row of rows) {
      console.log(
        `  ${row.createdAt}  w/${row.withdrawIdTail}  u/${row.userIdTail}  ` +
          `${row.debit.toFixed(2)} ${row.currency}  ${row.status}` +
          `${row.settles ? '' : '  (does not settle)'}`,
      );
      for (const account of row.accounts) {
        console.log(
          `      -> mcb/${account.accountIdTail}` +
            `${account.found ? '' : '  ACCOUNT NOT FOUND'}` +
            `  ${account.phone || account.email || '(no contact)'}` +
            `  balance=${account.balance || '0'}`,
        );
      }
    }
  }

  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[audit-legacy-mycashback-companions] failed:', error);
    process.exit(1);
  });
}
