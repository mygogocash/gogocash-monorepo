"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import {
  getPartner,
  issuePartnerCredential,
  listPartnerCredentials,
  revokePartnerCredential,
  updatePartner,
  type IssuedPartnerCredential,
  type PartnerAppSummary,
} from "@/lib/api/partnersApi";

const STATUS_OPTIONS: PartnerAppSummary["status"][] = [
  "draft",
  "sandbox",
  "live",
  "suspended",
];

/**
 * Detail surface for `/partners/[key]`.
 *
 * Phase-3 minimum: read the config, edit status + display_name, browse the
 * action set (read-only for now), and mint/revoke credentials with an
 * explicit one-shot plaintext reveal.
 *
 * Structured editing of `actions` and `chain_config` is out of scope here.
 * The API's canonicalizer refuses malformed shapes with a 400 that surfaces
 * back to the toast — so a Phase-4 editor can hang off this same surface
 * without changing the API contract.
 */
export default function PartnerDetail({ partnerKey }: { partnerKey: string }) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();

  const query = useQuery({
    queryKey: ["partners", "detail", partnerKey],
    queryFn: () => getPartner(partnerKey),
  });

  const credentialsQuery = useQuery({
    queryKey: ["partners", "credentials", partnerKey],
    queryFn: () => listPartnerCredentials(partnerKey),
  });

  const [displayName, setDisplayName] = useState<string | null>(null);
  const [status, setStatus] = useState<PartnerAppSummary["status"] | null>(
    null,
  );
  const [banner, setBanner] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const [plaintextReveal, setPlaintextReveal] =
    useState<IssuedPartnerCredential | null>(null);

  const patchMutation = useMutation({
    mutationFn: () =>
      updatePartner(partnerKey, {
        display_name: displayName ?? undefined,
        status: status ?? undefined,
      }),
    onSuccess: (next) => {
      setBanner({ tone: "info", text: "Partner updated." });
      setDisplayName(null);
      setStatus(null);
      queryClient.setQueryData(["partners", "detail", partnerKey], next);
      queryClient.invalidateQueries({ queryKey: ["partners", "list"] });
    },
    onError: (error) =>
      setBanner({ tone: "error", text: getApiErrorMessage(error) }),
  });

  const issueMutation = useMutation({
    mutationFn: (env: "sandbox" | "live") =>
      issuePartnerCredential(partnerKey, env),
    onSuccess: (issued) => {
      // The plaintext exists in memory ONCE — surface it via a modal-style
      // banner and rely on the operator to copy it. On close the reveal
      // state clears, matching the server-side "never returned again"
      // contract.
      setPlaintextReveal(issued);
      queryClient.invalidateQueries({
        queryKey: ["partners", "credentials", partnerKey],
      });
    },
    onError: (error) =>
      setBanner({ tone: "error", text: getApiErrorMessage(error) }),
  });

  const revokeMutation = useMutation({
    mutationFn: (credentialId: string) =>
      revokePartnerCredential(partnerKey, credentialId),
    onSuccess: () => {
      setBanner({ tone: "info", text: "Credential revoked." });
      queryClient.invalidateQueries({
        queryKey: ["partners", "credentials", partnerKey],
      });
    },
    onError: (error) =>
      setBanner({ tone: "error", text: getApiErrorMessage(error) }),
  });

  const canManage = can("partner:manage");
  const canCredentials = can("partner:credentials");

  if (query.isLoading) {
    return <div className="p-6 text-sm text-gray-500">Loading partner…</div>;
  }
  if (query.isError || !query.data) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-100">
        {query.error ? getApiErrorMessage(query.error) : "Partner not found."}
        <div className="mt-3">
          <Link
            href="/partners"
            className="text-brand-600 dark:text-brand-400 hover:underline"
          >
            ← Back to partners
          </Link>
        </div>
      </div>
    );
  }

  const partner = query.data;
  const nextDisplayName = displayName ?? partner.display_name;
  const nextStatus = status ?? partner.status;
  const dirty =
    nextDisplayName !== partner.display_name || nextStatus !== partner.status;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link
            href="/partners"
            className="text-brand-600 dark:text-brand-400 text-sm hover:underline"
          >
            ← All partners
          </Link>
          <h2 className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
            {partner.display_name}
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            <code>{partner.partner_key}</code> · revision{" "}
            {partner.config_revision}
          </p>
        </div>
      </div>

      {banner ? (
        <div
          className={`rounded-md border px-4 py-3 text-sm ${
            banner.tone === "error"
              ? "border-red-200 bg-red-50 text-red-800 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-100"
              : "border-brand-200 bg-brand-50 text-brand-900 dark:border-brand-900/40 dark:bg-brand-900/20 dark:text-brand-100"
          }`}
        >
          {banner.text}
        </div>
      ) : null}

      <section className="rounded-lg border border-gray-200 p-4 dark:border-gray-800">
        <h3 className="text-base font-semibold text-gray-900 dark:text-white">
          Config
        </h3>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-gray-700 dark:text-gray-200">
              Display name
            </span>
            <input
              type="text"
              value={nextDisplayName}
              disabled={!canManage}
              onChange={(e) => setDisplayName(e.target.value)}
              className="focus:border-brand-500 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            />
          </label>

          <label className="block text-sm">
            <span className="mb-1 block font-medium text-gray-700 dark:text-gray-200">
              Status
            </span>
            <select
              value={nextStatus}
              disabled={!canManage}
              onChange={(e) =>
                setStatus(e.target.value as PartnerAppSummary["status"])
              }
              className="focus:border-brand-500 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>

          <div className="text-sm text-gray-700 dark:text-gray-200">
            <span className="mb-1 block font-medium">Identity primary</span>
            <code>{partner.identity.primary}</code>
          </div>

          <div className="text-sm text-gray-700 dark:text-gray-200">
            <span className="mb-1 block font-medium">Auth mode</span>
            <code>{partner.auth_mode}</code>
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => patchMutation.mutate()}
            disabled={!canManage || !dirty || patchMutation.isPending}
            className="bg-brand-500 hover:bg-brand-600 rounded-md px-4 py-2 text-sm font-medium text-white shadow-sm transition disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-500"
          >
            {patchMutation.isPending ? "Saving…" : "Save changes"}
          </button>
        </div>
      </section>

      <section className="rounded-lg border border-gray-200 p-4 dark:border-gray-800">
        <h3 className="text-base font-semibold text-gray-900 dark:text-white">
          Actions ({partner.actions.length})
        </h3>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Read-only in Phase 3. Structured editing lands in Phase 4 once we know
          what real partners need to see in the picker.
        </p>
        <div className={`mt-4 ${ADMIN_TABLE_SCROLL_CLASS}`}>
          <table className="min-w-full divide-y divide-gray-200 text-sm dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-gray-900/40">
              <tr>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Action
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Verification
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Rank-bearing
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Value
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Cap
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
              {partner.actions.map((action) => (
                <tr key={action.action_key}>
                  <td className="px-4 py-2 font-medium text-gray-900 dark:text-white">
                    {action.action_key}
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {action.verification_mode}
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {action.rank_bearing ? "yes" : "no"}
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {action.value_kind}
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {action.per_user_cap ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-gray-200 p-4 dark:border-gray-800">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">
              Credentials
            </h3>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Up to two active per environment for zero-downtime rotation. The
              plaintext secret is shown ONCE at issue time — copy it before the
              reveal is dismissed.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => issueMutation.mutate("sandbox")}
              disabled={!canCredentials || issueMutation.isPending}
              className="border-brand-500 text-brand-600 hover:bg-brand-50 dark:hover:bg-brand-900/20 rounded-md border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:border-gray-300 disabled:text-gray-400"
            >
              Issue sandbox
            </button>
            <button
              type="button"
              onClick={() => issueMutation.mutate("live")}
              disabled={!canCredentials || issueMutation.isPending}
              className="rounded-md bg-red-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-600 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-500"
            >
              Issue live
            </button>
          </div>
        </div>

        {plaintextReveal ? (
          <div className="mt-4 rounded-md border border-yellow-400 bg-yellow-50 px-4 py-3 text-sm text-yellow-900 dark:border-yellow-500/40 dark:bg-yellow-900/20 dark:text-yellow-100">
            <div className="font-semibold">
              Copy this secret now — it will never be shown again.
            </div>
            <div className="mt-2 grid grid-cols-1 gap-1">
              <div>
                <span className="mr-2 font-medium">Credential id:</span>
                <code>{plaintextReveal.credential_id}</code>
              </div>
              <div>
                <span className="mr-2 font-medium">Secret:</span>
                <code>{plaintextReveal.plaintext_secret}</code>
              </div>
              <div>
                <span className="mr-2 font-medium">Env:</span>
                <code>{plaintextReveal.env}</code>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPlaintextReveal(null)}
              className="mt-3 rounded-md border border-yellow-500 px-3 py-1 text-xs font-medium text-yellow-900 hover:bg-yellow-100 dark:text-yellow-100 dark:hover:bg-yellow-900/40"
            >
              I've copied it — dismiss
            </button>
          </div>
        ) : null}

        <div className={`mt-4 ${ADMIN_TABLE_SCROLL_CLASS}`}>
          <table className="min-w-full divide-y divide-gray-200 text-sm dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-gray-900/40">
              <tr>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Credential id
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Env
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Status
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Last used
                </th>
                <th className="px-4 py-2 text-right font-semibold text-gray-600 dark:text-gray-300">
                  &nbsp;
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
              {(credentialsQuery.data ?? []).map((cred) => (
                <tr key={cred.credential_id}>
                  <td className="px-4 py-2">
                    <code>{cred.credential_id}</code>
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {cred.env}
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {cred.status}
                  </td>
                  <td className="px-4 py-2 text-gray-700 dark:text-gray-200">
                    {cred.last_used_at
                      ? new Date(cred.last_used_at).toLocaleString()
                      : "—"}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {cred.status === "active" ? (
                      <button
                        type="button"
                        onClick={() =>
                          revokeMutation.mutate(cred.credential_id)
                        }
                        disabled={!canCredentials || revokeMutation.isPending}
                        className="text-sm text-red-600 hover:underline disabled:cursor-not-allowed disabled:text-gray-400 dark:text-red-400"
                      >
                        Revoke
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {credentialsQuery.isLoading ? (
                <tr>
                  <td
                    colSpan={5}
                    className="text-head-sm px-4 py-6 text-center text-gray-600 dark:text-gray-400"
                  >
                    Loading credentials…
                  </td>
                </tr>
              ) : credentialsQuery.isError ? (
                // A failed fetch must not read as "none issued" — an operator
                // acting on that would issue a duplicate credential.
                <tr>
                  <td
                    colSpan={5}
                    className="text-head-sm px-4 py-6 text-center text-red-600 dark:text-red-500"
                  >
                    {getApiErrorMessage(
                      credentialsQuery.error,
                      "Couldn't load credentials.",
                    )}
                  </td>
                </tr>
              ) : (credentialsQuery.data ?? []).length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-6 text-center text-sm text-gray-500 dark:text-gray-400"
                  >
                    No credentials yet. Issue one above to allow the partner to
                    start signing ingest calls.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
