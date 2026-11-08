"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import {
  adjudicateMyCashback,
  formatAmounts,
  listStrandedMyCashbackAccounts,
  previewMyCashbackAdjudication,
  type MyCashbackPreviewSummary,
  type Preview,
  type StrandedAccount,
} from "@/lib/api/moneyOperationsApi";
import ConfirmMoneyOperation from "./ConfirmMoneyOperation";

function yesNo(value: boolean) {
  return value ? "Yes" : "No";
}

/**
 * Admin → MyCashback users → Contested (#2889). Funded MyCashback accounts
 * no member holds a link to, and for each, everyone who could claim it side by
 * side. The admin picks the owner; the server applies the adjudication rules
 * (it refuses when settled withdrawals name someone else) and logs the choice.
 */
export default function ContestedMyCashbackPanel() {
  const { apiRole, can, isHq } = usePermissions();
  // Mirrors the API: `@Roles('approver')` + `withdraw:approve`, rank first
  // (Super Admin and Admin no longer list the permission, #3113).
  const allowed =
    isHq &&
    meetsApiRoleFloor(apiRole, "approver", () => can("withdraw:approve"));
  const accountsQuery = useQuery<{
    rows: StrandedAccount[];
    total: number;
    truncated: boolean;
    total_thb: string;
  }>({
    queryKey: ["money-operations", "mycashback-stranded"],
    queryFn: listStrandedMyCashbackAccounts,
    enabled: allowed,
  });
  const accounts = accountsQuery.data ?? null;
  const loadError = accountsQuery.error
    ? getApiErrorMessage(
        accountsQuery.error,
        "Couldn't load MyCashback accounts.",
      )
    : null;
  const load = () => accountsQuery.refetch();
  const [accountId, setAccountId] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [preview, setPreview] =
    useState<Preview<MyCashbackPreviewSummary> | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  async function openAccount(id: string, userId?: string) {
    setAccountId(id);
    setCandidate(userId ?? null);
    setPreviewError(null);
    if (!userId) setPreview(null);
    try {
      setPreview(
        await previewMyCashbackAdjudication({
          account_id: id,
          user_id: userId,
        }),
      );
    } catch (error) {
      setPreviewError(getApiErrorMessage(error, "Couldn't load this account."));
    }
  }

  if (!allowed) {
    return (
      <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
        Deciding MyCashback ownership needs HQ access and withdrawal approval
        permission.
      </p>
    );
  }

  const summary = preview?.summary;
  const verdict = summary?.verdict;

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          MyCashback accounts with a balance that no member is linked to. Link
          one only when you have verified who owns it, for example from the
          MyCashback registration email.
        </p>
        {accounts ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {accounts.total} accounts
            {accounts.truncated ? " (first 200 shown)" : ""} · THB{" "}
            {accounts.total_thb}
          </p>
        ) : null}
      </div>

      {loadError ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {loadError}
        </p>
      ) : null}
      {accounts && accounts.rows.length === 0 ? (
        <p className="text-head-md-desc text-gray-600">
          No unlinked funded accounts.
        </p>
      ) : null}
      {accounts && accounts.rows.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="text-head-md-desc min-w-full text-left">
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Account</th>
                <th className="px-3 py-2">Phone</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2">Balance (THB)</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {accounts.rows.map((row) => (
                <tr
                  key={row.account_id}
                  className="border-t border-gray-100 dark:border-gray-800"
                >
                  <td className="px-3 py-2 font-mono">
                    {row.buyer_id ?? row.account_id}
                  </td>
                  <td className="px-3 py-2">{row.phone}</td>
                  <td className="px-3 py-2">{row.email}</td>
                  <td className="px-3 py-2">{row.balance_thb}</td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => void openAccount(row.account_id)}
                      className="text-head-sm-desc rounded-lg border border-gray-300 px-2 py-1 dark:border-gray-600"
                    >
                      See claimants
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {accountId ? (
        <section
          aria-label="Claimants"
          className="text-head-md-desc space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
        >
          {previewError ? (
            <p className="text-red-600" role="alert">
              {previewError}
            </p>
          ) : null}
          {summary ? (
            <>
              <h3 className="text-head-md font-semibold text-gray-800 dark:text-white">
                Account {summary.account.buyer_id ?? summary.account.account_id}{" "}
                · THB {summary.account.balance_thb}
              </h3>
              {summary.claimants.length === 0 ? (
                <p className="text-gray-600">
                  No member matches this account&apos;s phone or email.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {summary.claimants.map((claimant) => (
                    <article
                      key={claimant.user_id}
                      className={`rounded-lg border p-3 ${candidate === claimant.user_id ? "border-brand-500" : "border-gray-200 dark:border-gray-800"}`}
                    >
                      <p className="text-head-sm-desc font-mono">
                        {claimant.user_id}
                      </p>
                      <dl className="mt-2 space-y-1">
                        <div>Mobile: {claimant.mobile}</div>
                        <div>Email: {claimant.email}</div>
                        <div>
                          Joined:{" "}
                          {claimant.joined_at
                            ? String(claimant.joined_at).slice(0, 10)
                            : "—"}
                        </div>
                        <div>
                          Matches account contact:{" "}
                          {yesNo(claimant.matches_account_contact)}
                        </div>
                        <div>
                          Already linked elsewhere:{" "}
                          {yesNo(claimant.holds_other_links)}
                        </div>
                        <div>
                          Paid withdrawals from this account:{" "}
                          {claimant.settled_withdrawals} (
                          {formatAmounts(claimant.settled_amount_by_currency)})
                        </div>
                        {claimant.disabled ? <div>Account disabled</div> : null}
                      </dl>
                      <button
                        type="button"
                        onClick={() =>
                          void openAccount(accountId, claimant.user_id)
                        }
                        className="text-head-sm-desc mt-2 rounded-lg border border-gray-300 px-2 py-1 dark:border-gray-600"
                      >
                        Preview as owner
                      </button>
                    </article>
                  ))}
                </div>
              )}

              {verdict ? (
                verdict.ok ? (
                  <div className="space-y-2">
                    {verdict.warnings.map((warning) => (
                      <p
                        key={warning}
                        className="text-amber-700 dark:text-amber-600"
                        role="note"
                      >
                        {warning}
                      </p>
                    ))}
                    <ConfirmMoneyOperation
                      previewToken={preview?.preview_token}
                      confirmLabel="Link account to this member"
                      effect={`Links this MyCashback account (THB ${summary.account.balance_thb}) to member ${summary.subject_user_id}. They can then withdraw it; the other claimants cannot.`}
                      disabled={!summary.apply_enabled}
                      disabledReason="Recording ownership decisions is switched off on this server (MYCASHBACK_ADJUDICATION_ENABLED)."
                      onConfirm={(fields) =>
                        adjudicateMyCashback({
                          ...fields,
                          account_id: accountId,
                          user_id: summary.subject_user_id ?? "",
                        })
                      }
                      onDone={(result) => {
                        if (result.operation_status === "completed") {
                          toast.success(
                            "Linked. The decision is in the activity log.",
                          );
                        } else {
                          toast.error(
                            `Not linked: ${String(result.refusal ?? "refused")}`,
                          );
                        }
                        setAccountId(null);
                        setPreview(null);
                        void load();
                      }}
                    />
                  </div>
                ) : (
                  <p className="text-red-600" role="alert">
                    Cannot link: {verdict.message}
                  </p>
                )
              ) : null}
            </>
          ) : !previewError ? (
            <p className="text-gray-600">Loading claimants…</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
