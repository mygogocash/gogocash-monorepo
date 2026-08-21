"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import NoData from "@/components/common/NoData";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  listPartners,
  seedMiniPay,
  type PartnerAppSummary,
} from "@/lib/api/partnersApi";
import { usePermissions } from "@/hooks/usePermissions";

const STATUS_BADGE_CLASSES: Record<PartnerAppSummary["status"], string> = {
  draft: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
  sandbox:
    "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  live: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200",
  suspended: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
};

/**
 * Simple list surface for `/partners`.
 *
 * Deliberately minimal — Phase 3 ships the CRUD API and the RBAC seams; the
 * richer editor (per-action inspector, credential rotation UI) is a Phase 4
 * concern once we know what real partners want to see. Anything more here
 * would be UI speculation ahead of that feedback.
 */
export default function PartnersTable() {
  const cardList = useAdminCardList();
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const [banner, setBanner] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["partners", "list"],
    queryFn: () => listPartners(),
  });

  const seedMutation = useMutation({
    mutationFn: () => seedMiniPay(),
    onSuccess: (result) => {
      setBanner(
        result.created
          ? "MiniPay draft partner seeded."
          : "MiniPay draft partner already exists — refreshed to seed defaults.",
      );
      queryClient.invalidateQueries({ queryKey: ["partners", "list"] });
    },
    onError: (error) => setBanner(getApiErrorMessage(error)),
  });

  const rows = useMemo(() => query.data ?? [], [query.data]);
  const canSeed = can("partner:manage");

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Partner apps
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Registered integrators (see epic #1060). The seed button below
            provisions the canonical MiniPay draft with the exact action set the
            customer app expects on day one.
          </p>
        </div>
        <button
          type="button"
          onClick={() => seedMutation.mutate()}
          disabled={!canSeed || seedMutation.isPending}
          className="bg-brand-500 hover:bg-brand-600 rounded-md px-4 py-2 text-sm font-medium text-white shadow-sm transition disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-500"
        >
          {seedMutation.isPending ? "Seeding…" : "Seed MiniPay draft"}
        </button>
      </div>

      {banner ? (
        <div className="border-brand-200 bg-brand-50 text-brand-900 dark:border-brand-900/40 dark:bg-brand-900/20 dark:text-brand-100 rounded-md border px-4 py-3 text-sm">
          {banner}
        </div>
      ) : null}

      {query.isLoading ? (
        <div className="rounded-md border border-dashed border-gray-200 p-6 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
          Loading partners…
        </div>
      ) : query.isError ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-100">
          {getApiErrorMessage(query.error)}
        </div>
      ) : rows.length === 0 ? (
        <NoData title="No partners yet">
          Seed the MiniPay draft above to see the first partner shape.
        </NoData>
      ) : cardList ? (
        <div className="flex flex-col gap-3">
          {rows.map((partner) => (
            <AdminListCard
              key={partner.partner_key}
              title={
                <Link
                  href={`/partners/${encodeURIComponent(partner.partner_key)}`}
                  className="text-brand-600 dark:text-brand-400 hover:underline"
                >
                  {partner.display_name}
                </Link>
              }
              subtitle={partner.partner_key}
              status={
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[partner.status]}`}
                >
                  {partner.status}
                </span>
              }
              facts={[
                { label: "Auth", value: partner.auth_mode },
                { label: "Actions", value: String(partner.actions.length) },
                { label: "Rev", value: String(partner.config_revision) },
              ]}
            />
          ))}
        </div>
      ) : (
        <div
          className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-lg border border-gray-200 dark:border-gray-800`}
        >
          <table className="min-w-full divide-y divide-gray-200 text-sm dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-gray-900/40">
              <tr>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Partner
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Status
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Auth
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Actions
                </th>
                <th className="px-4 py-2 text-left font-semibold text-gray-600 dark:text-gray-300">
                  Rev
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
              {rows.map((partner) => (
                <tr
                  key={partner.partner_key}
                  className="hover:bg-gray-50 dark:hover:bg-gray-900/20"
                >
                  <td className="px-4 py-3">
                    <Link
                      href={`/partners/${encodeURIComponent(partner.partner_key)}`}
                      className="text-brand-600 dark:text-brand-400 font-medium hover:underline"
                    >
                      {partner.display_name}
                    </Link>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {partner.partner_key}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[partner.status]}`}
                    >
                      {partner.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-gray-700 dark:text-gray-200">
                    {partner.auth_mode}
                  </td>
                  <td className="px-4 py-3 text-gray-700 dark:text-gray-200">
                    {partner.actions.length}
                  </td>
                  <td className="px-4 py-3 text-gray-700 dark:text-gray-200">
                    {partner.config_revision}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
