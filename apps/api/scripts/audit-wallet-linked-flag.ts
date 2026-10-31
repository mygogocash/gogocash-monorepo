/**
 * READ-ONLY check for #1526. One member. Compares the MyCashback linked flag
 * with the figure the admin MyCashback tile shows.
 *
 * The customer app and admin call the same balance function. The app shows the
 * MyCashback row only when that response is linked (`CustomerWalletScreen`).
 * An unlinked member is zero on both sides: admin says "Not linked", the app
 * hides the row. This script reads that flag and, when the member is linked
 * and every amount is THB, the same available figure
 * (`total balance − reserved withdrawals`). It does not call FX. A foreign
 * amount is reported as needing FX rather than printed as a guessed baht
 * figure. It never matches a MyCashback account by phone or email.
 *
 * `git log archive/main-pre-reset-2026-10-16 --grep 1526` does not name a
 * wallet commit. The linked-row gate on current main is #2624 (`b7ae1f210`).
 *
 * Usage (a read-only Mongo user; the founder runs this):
 *   MONGO_URI='<read-only uri>' npm run audit:wallet-linked-flag -- --member=6a4f947670415b9562d70340
 *   MONGO_URI='<read-only uri>' npm run audit:wallet-linked-flag -- --member=<id> --json
 *
 * Never writes. Write flags are refused. Exit codes: 0 ok, 1 runtime, 2 usage.
 */

import 'dotenv/config';

import { Types } from 'mongoose';

import { cutMoneyToMinor } from '@gogocash/contracts';
import { resolveLinkedMyCashbackIds } from '../src/user/mycashback-link';
import { reservedWithdrawStatusMongoMatch } from '../src/withdraw/withdraw-status';
import {
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

const MEMBER_ID = /^[a-f0-9]{24}$/i;

export type WalletLinkedFlagAudit =
  | { outcome: 'not_found'; memberId: string }
  | { outcome: 'unlinked'; memberId: string }
  | {
      outcome: 'linked';
      memberId: string;
      linkedAccountCount: number;
      /** Same raw subtraction `checkWithdrawMyCashback` returns as availableTHB. */
      availableThb: number;
      /** Cut to 2 decimals, the admin tile headline. */
      headlineThb: string;
    }
  | {
      outcome: 'needs_fx';
      memberId: string;
      linkedAccountCount: number;
      reason: 'foreign_currency' | 'unreadable_amount';
    };

type BalanceRow = { currency?: string | null; amount?: unknown };
type ReservedRow = {
  currency?: string | null;
  amountNet?: unknown;
  voided?: boolean;
};

/**
 * The admin figure for one member, from already-loaded rows.
 *
 * Unlinked is zero even when balance rows were passed in. That is the
 * fail-closed rule: a balance that is not on `mycashback_linked_ids` is not
 * this member's admin figure.
 */
export function myCashbackFigureForLink(input: {
  linkedIds: readonly string[];
  balances: readonly BalanceRow[];
  reserved: readonly ReservedRow[];
}):
  | { outcome: 'unlinked' }
  | { outcome: 'needs_fx'; reason: 'foreign_currency' | 'unreadable_amount' }
  | { outcome: 'linked'; availableThb: number; headlineThb: string } {
  if (input.linkedIds.length === 0) {
    return { outcome: 'unlinked' };
  }

  let balanceThb = 0;
  for (const row of input.balances) {
    const currency = row.currency || 'THB';
    const amount = readAmount(row.amount);
    if (amount === 'unreadable') {
      return { outcome: 'needs_fx', reason: 'unreadable_amount' };
    }
    if (amount === 0) continue;
    if (currency !== 'THB') {
      return { outcome: 'needs_fx', reason: 'foreign_currency' };
    }
    balanceThb += amount;
  }

  let reservedThb = 0;
  for (const row of input.reserved) {
    if (row.voided) continue;
    const amount = readAmount(row.amountNet);
    if (amount === 'unreadable') {
      return { outcome: 'needs_fx', reason: 'unreadable_amount' };
    }
    if (amount === 0) continue;
    // Withdrawals do not default a missing currency to THB. The balance
    // service sends that row through FX.
    if (row.currency !== 'THB') {
      return { outcome: 'needs_fx', reason: 'foreign_currency' };
    }
    reservedThb += amount;
  }

  const availableThb = balanceThb - reservedThb;
  return {
    outcome: 'linked',
    availableThb,
    headlineThb: formatCutThb(availableThb),
  };
}

function readAmount(value: unknown): number | 'unreadable' {
  if (value == null || value === '') return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unreadable';
  return value;
}

function formatCutThb(amount: number): string {
  const minor = cutMoneyToMinor(amount);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function formatWalletLinkedFlagAudit(
  audit: WalletLinkedFlagAudit,
): string {
  const lines = ['#1526 wallet linked-flag audit', `member: ${audit.memberId}`];
  switch (audit.outcome) {
    case 'not_found':
      lines.push('linked: unknown', 'note: no user with that id');
      break;
    case 'unlinked':
      lines.push(
        'linked: false',
        'linked_accounts: 0',
        'admin_mycashback_available_thb: 0',
        'admin_headline: Not linked',
        'app_shows_mycashback_row: false',
        'note: unlinked is zero on both sides. The app hides the row. This script does not match by phone or email.',
      );
      break;
    case 'linked':
      lines.push(
        'linked: true',
        `linked_accounts: ${audit.linkedAccountCount}`,
        `admin_mycashback_available_thb: ${audit.availableThb}`,
        `admin_headline: ${audit.headlineThb} THB`,
        'app_shows_mycashback_row: true',
        'note: THB only, so no FX. Headline is cut to 2 decimals, same rule as the admin tile.',
      );
      break;
    case 'needs_fx':
      lines.push(
        'linked: true',
        `linked_accounts: ${audit.linkedAccountCount}`,
        'admin_mycashback_available_thb: refused',
        `reason: ${audit.reason}`,
        'app_shows_mycashback_row: true',
        'note: a non-THB amount needs the live FX table. This script will not invent the admin headline.',
      );
      break;
    default: {
      const unreachable: never = audit;
      return unreachable;
    }
  }
  return lines.join('\n');
}

export async function runWalletLinkedFlagAudit(
  db: ReadOnlyAuditDb,
  memberId: string,
): Promise<WalletLinkedFlagAudit> {
  const users = await db
    .collection('users')
    .find({ _id: new Types.ObjectId(memberId) }, { mycashback_linked_ids: 1 })
    .toArray();
  const user = users[0];
  if (!user) return { outcome: 'not_found', memberId };

  const linkedIds = resolveLinkedMyCashbackIds({
    mycashback_linked_ids: user.mycashback_linked_ids as
      | (Types.ObjectId | string)[]
      | null
      | undefined,
  });
  if (linkedIds.length === 0) return { outcome: 'unlinked', memberId };

  const accounts = await db
    .collection('usermycashbacks')
    .find({ _id: { $in: linkedIds } }, { balance: 1 })
    .toArray();
  const balances: BalanceRow[] = [];
  for (const account of accounts) {
    if (!Array.isArray(account.balance)) continue;
    for (const entry of account.balance) {
      if (entry == null || typeof entry !== 'object') continue;
      const row = entry as { currency?: unknown; amount?: unknown };
      balances.push({
        currency: typeof row.currency === 'string' ? row.currency : null,
        amount: row.amount,
      });
    }
  }

  const withdrawals = await db
    .collection('withdraws')
    .find(
      {
        mycashback_id: { $in: linkedIds },
        status: reservedWithdrawStatusMongoMatch(),
        mycashback_voided_at: null,
      },
      { currency: 1, amount_net: 1 },
    )
    .toArray();
  const reserved: ReservedRow[] = withdrawals.map((row) => ({
    currency: typeof row.currency === 'string' ? row.currency : null,
    amountNet: row.amount_net,
    voided: false,
  }));

  const figure = myCashbackFigureForLink({
    linkedIds: linkedIds.map((id) => String(id)),
    balances,
    reserved,
  });
  switch (figure.outcome) {
    case 'unlinked':
      return { outcome: 'unlinked', memberId };
    case 'needs_fx':
      return {
        outcome: 'needs_fx',
        memberId,
        linkedAccountCount: linkedIds.length,
        reason: figure.reason,
      };
    case 'linked':
      return {
        outcome: 'linked',
        memberId,
        linkedAccountCount: linkedIds.length,
        availableThb: figure.availableThb,
        headlineThb: figure.headlineThb,
      };
    default: {
      const unreachable: never = figure;
      return unreachable;
    }
  }
}

const USAGE = `Usage: npm run audit:wallet-linked-flag -- --member=<24-hex user id> [--json]

Read-only check for #1526. Prints whether that member has a MyCashback link
and, when every linked amount is THB, the admin tile's available figure.
Unlinked prints "Not linked" and 0. A foreign amount is refused rather than
converted. Never writes. Requires MONGO_URI (use a read-only user).
Exit codes: 0 ok, 1 runtime error, 2 usage/config.`;

function memberIdFrom(argv: readonly string[]): string {
  const parsed = parseReadOnlyAuditArgs(argv, ['member']);
  const member = parsed.values.member?.[0] ?? '';
  if (!MEMBER_ID.test(member)) {
    throw new ReadOnlyAuditUsageError(
      '--member must be one 24-hex user id.',
    );
  }
  return member;
}

export function runWalletLinkedFlagAuditCli(
  argv: readonly string[],
): Promise<void> {
  return runReadOnlyAuditCli({
    name: 'audit-wallet-linked-flag',
    argv,
    usage: USAGE,
    valueOptions: ['member'],
    validate: (parsed) => {
      void memberIdFrom(
        parsed.values.member?.[0] ? [`--member=${parsed.values.member[0]}`] : [],
      );
    },
    run: async (db, parsed) => {
      const memberId = parsed.values.member?.[0] ?? '';
      const audit = await runWalletLinkedFlagAudit(db, memberId);
      if (parsed.json) return JSON.stringify(audit);
      return formatWalletLinkedFlagAudit(audit);
    },
  });
}

if (require.main === module) {
  void runWalletLinkedFlagAuditCli(process.argv.slice(2));
}
