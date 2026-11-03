"use client";

import { startTransition, useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

import Button from "@/components/ui/button/Button";
import { fetchAdminEmailMembers } from "@/lib/adminEmailsApi";
import { devApiError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { NotificationCampaignEmailRow } from "@gogocash/contracts";

/** A 403: since #4232 the API lists member emails to a Super Admin only. */
function isRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status =
    (error as { response?: { status?: unknown } }).response?.status ??
    (error as { status?: unknown }).status;
  return status === 403;
}

export default function MemberEmailList({ market }: { market: string }) {
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refused, setRefused] = useState(false);
  const [members, setMembers] = useState<NotificationCampaignEmailRow[]>([]);
  const [total, setTotal] = useState(0);
  const limit = 50;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await fetchAdminEmailMembers(market, page, limit);
      setRefused(false);
      setMembers(result.members);
      setTotal(result.pagination.total);
    } catch (error) {
      if (isRefusal(error)) {
        // Not an empty list and not a fault: this admin may not see it.
        setRefused(true);
        return;
      }
      devApiError("member emails", error);
      toast.error(getApiErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [market, page]);

  useEffect(() => {
    startTransition(() => {
      void load();
    });
  }, [load]);

  const lastPage = Math.max(1, Math.ceil(total / limit));

  return (
    <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div>
        <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
          Member emails we can send to
        </h2>
        <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
          Verified addresses with email notifications turned on in this market.
          Opening this list is access-logged. People who never opted in are not
          shown.
        </p>
      </div>
      {refused ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          Only a Super Admin can see member emails.
        </p>
      ) : loading ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          Loading…
        </p>
      ) : members.length === 0 ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          No deliverable member emails in {market}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="text-head-sm min-w-full text-left">
            <thead>
              <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
                <th className="py-2 pr-4 font-medium">Email</th>
                <th className="py-2 pr-4 font-medium">Market</th>
                <th className="py-2 pr-4 font-medium">Country</th>
                <th className="py-2 font-medium">Tier</th>
              </tr>
            </thead>
            <tbody>
              {members.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-gray-100 dark:border-gray-800"
                >
                  <td className="py-2 pr-4 text-gray-900 dark:text-white">
                    {row.email}
                  </td>
                  <td className="py-2 pr-4">{row.market ?? "—"}</td>
                  <td className="py-2 pr-4">{row.country ?? "—"}</td>
                  <td className="py-2">{row.membership_tier ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {refused ? null : (
        <div className="text-head-sm flex items-center gap-3 text-gray-600 dark:text-gray-400">
          <span>
            {total} deliverable address{total === 1 ? "" : "es"}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || page <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Previous
          </Button>
          <span>
            Page {page} of {lastPage}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || page >= lastPage}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </section>
  );
}
