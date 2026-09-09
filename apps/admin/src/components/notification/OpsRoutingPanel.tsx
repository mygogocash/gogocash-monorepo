"use client";

import { useEffect, useState } from "react";
import toast from "react-hot-toast";

import { fetchAdminOpsRouting } from "@/lib/adminEmailsApi";
import { devApiError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { AdminOpsRoutingResponse } from "@gogocash/contracts";

const EMPTY: AdminOpsRoutingResponse = {
  shared_mailbox_configured: false,
  events: [],
  admin_emails: [],
};

export default function OpsRoutingPanel() {
  const [routing, setRouting] = useState<AdminOpsRoutingResponse>(EMPTY);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchAdminOpsRouting()
      .then((result) => {
        if (!cancelled) setRouting(result);
      })
      .catch((error) => {
        devApiError("ops routing", error);
        toast.error(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="space-y-6 rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div>
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          Ops alert routing
        </h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Shared mailbox stays in environment config and is never shown here.
          Role copies use live admin-user emails.
        </p>
      </div>
      {loading ? (
        <p className="text-sm text-gray-600 dark:text-gray-400">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-gray-800 dark:text-gray-200">
            Shared ops mailbox:{" "}
            <strong>
              {routing.shared_mailbox_configured ? "configured" : "missing"}
            </strong>
          </p>
          <div>
            <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
              Admin emails we have
            </h3>
            {routing.admin_emails.length === 0 ? (
              <p className="text-sm text-gray-600 dark:text-gray-400">
                No super-admin or admin-tier addresses on file.
              </p>
            ) : (
              <ul className="space-y-1 text-sm text-gray-800 dark:text-gray-200">
                {routing.admin_emails.map((row) => (
                  <li key={`${row.role}:${row.email}`}>
                    {row.email}{" "}
                    <span className="text-gray-500">({row.role})</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-gray-500 dark:border-gray-700">
                  <th className="py-2 pr-4 font-medium">Alert</th>
                  <th className="py-2 font-medium">Copied roles</th>
                </tr>
              </thead>
              <tbody>
                {routing.events.map((event) => (
                  <tr
                    key={event.key}
                    className="border-b border-gray-100 dark:border-gray-800"
                  >
                    <td className="py-2 pr-4 font-mono text-xs">{event.key}</td>
                    <td className="py-2">{event.roles.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
