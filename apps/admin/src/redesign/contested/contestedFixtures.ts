import type {
  AdminV2StrandedAccount,
  AdminV2StrandedAccountsResponse,
} from "@gogocash/contracts";

import type {
  MyCashbackClaimant,
  MyCashbackPreviewSummary,
  MyCashbackVerdict,
  Preview,
} from "@/lib/api/moneyOperationsApi";
import {
  CONTESTED_ACCOUNTS,
  CONTESTED_CLAIMS,
  CONTESTED_IDS,
} from "@/lib/mockContested";

/**
 * MyCashback contested test data (#4197). The values live in mockContested,
 * which must load nothing (no-circular-deps.test.ts); the annotations here
 * type every one of them against the admin's API types at compile time.
 * Tokens are low-entropy on purpose (gitleaks).
 */

export const A01 = CONTESTED_IDS.A01;
export const A02 = CONTESTED_IDS.A02;
export const B1 = CONTESTED_IDS.B1;
export const B2 = CONTESTED_IDS.B2;
export const B3 = CONTESTED_IDS.B3;
export const B4 = CONTESTED_IDS.B4;

function accountOf(accountId: string): MyCashbackPreviewSummary["account"] {
  const account = CONTESTED_ACCOUNTS.find(
    (row) => row.account_id === accountId,
  );
  if (!account) throw new Error(`no fixture account ${accountId}`);
  return { ...account };
}

function claimsOf(
  accountId: string,
): { claimant: MyCashbackClaimant; verdict: MyCashbackVerdict }[] {
  return (CONTESTED_CLAIMS[accountId] ?? []).map((claim) => ({
    claimant: {
      ...claim.claimant,
      settled_amount_by_currency: {
        ...claim.claimant.settled_amount_by_currency,
      },
    },
    verdict: claim.verdict.ok
      ? { ok: true, warnings: [...claim.verdict.warnings] }
      : { ...claim.verdict },
  }));
}

function rowOf(accountId: string): AdminV2StrandedAccount {
  const account = accountOf(accountId);
  return {
    account_id: account.account_id,
    buyer_id: account.buyer_id,
    phone: account.phone,
    email: account.email,
    balance_thb: account.balance_thb,
  };
}

/**
 * GET .../mycashback/stranded for the five accounts, in the server's order
 * (by account ID), with its exact THB total: 1250.5 + 89.99 + 3.125 + 0.375 +
 * 512 = 1855.99.
 */
export const BOARD_LIST: AdminV2StrandedAccountsResponse = {
  rows: CONTESTED_ACCOUNTS.map((account) => rowOf(account.account_id)),
  total: 5,
  truncated: false,
  total_thb: "1855.99",
};

/** One list row: the first account, with any field overridden. */
export function strandedRow(
  overrides: Partial<AdminV2StrandedAccount> = {},
): AdminV2StrandedAccount {
  return { ...rowOf(A01), ...overrides };
}

/** POST .../mycashback/preview with no member: the account, everyone who claims it, and the switch. */
export function claimantsPreview(
  accountId: string,
  applyEnabled = true,
): Preview<MyCashbackPreviewSummary> {
  return {
    summary: {
      account: accountOf(accountId),
      claimants: claimsOf(accountId).map((claim) => claim.claimant),
      apply_enabled: applyEnabled,
    },
  };
}

/**
 * POST .../mycashback/preview with a member: the server's verdict and, for a
 * member it allows, the token Link must carry ("tok-a01-b1-aaaaaaaaaaaa"). A
 * refused member gets no token.
 */
export function memberPreview(
  accountId: string,
  userId: string,
  applyEnabled = true,
): Preview<MyCashbackPreviewSummary> {
  const claim = claimsOf(accountId).find(
    (row) => row.claimant.user_id === userId,
  );
  if (!claim) throw new Error(`no fixture member ${userId} on ${accountId}`);
  const summary: MyCashbackPreviewSummary = {
    ...claimantsPreview(accountId, applyEnabled).summary,
    subject_user_id: userId,
    verdict: claim.verdict,
  };
  if (!claim.verdict.ok) return { summary };
  return {
    preview_token: `tok-${accountId.slice(-3)}-${userId.slice(-2)}-aaaaaaaaaaaa`,
    expires_at: "2026-11-02T10:15:00.000Z",
    summary,
  };
}

/** The preview answer a test API mock gives: the claimants with no member, else that member's verdict. */
export function previewAnswer(params: {
  account_id: string;
  user_id?: string;
}): Promise<Preview<MyCashbackPreviewSummary>> {
  return Promise.resolve(
    params.user_id
      ? memberPreview(params.account_id, params.user_id)
      : claimantsPreview(params.account_id),
  );
}

/** The words the server sends with a refused member's verdict. */
export function refusalOf(accountId: string, userId: string): string {
  const verdict = memberPreview(accountId, userId).summary.verdict;
  if (!verdict || verdict.ok) throw new Error(`${userId} is not refused`);
  return verdict.message;
}

/** The warnings the server sends with an allowed member's verdict. */
export function warningsOf(accountId: string, userId: string): string[] {
  const verdict = memberPreview(accountId, userId).summary.verdict;
  if (!verdict || !verdict.ok) throw new Error(`${userId} is refused`);
  return verdict.warnings;
}
