"use client";

import { useEffect, useState } from "react";
import toast from "react-hot-toast";

import { fetchAdminEmailCatalog } from "@/lib/adminEmailsApi";
import { devApiError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { AdminEmailCatalogEvent } from "@gogocash/contracts";

export default function EmailCatalogPanel() {
  const [events, setEvents] = useState<AdminEmailCatalogEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchAdminEmailCatalog()
      .then((result) => {
        if (!cancelled) setEvents(result.events);
      })
      .catch((error) => {
        devApiError("email catalog", error);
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
    <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div>
        <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
          Transactional email catalog
        </h2>
        <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
          Code-owned member events. Security rows always send. This view is
          read-only — copy and wiring stay in the API catalog.
        </p>
      </div>
      {loading ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          Loading…
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="text-head-sm min-w-full text-left">
            <thead>
              <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
                <th className="py-2 pr-4 font-medium">Event</th>
                <th className="py-2 pr-4 font-medium">Category</th>
                <th className="py-2 pr-4 font-medium">Channels</th>
                <th className="py-2 font-medium">Always send</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr
                  key={event.key}
                  className="border-b border-gray-100 dark:border-gray-800"
                >
                  <td className="py-2 pr-4 text-gray-900 dark:text-white">
                    <div>{event.label}</div>
                    <div className="text-head-sm-desc text-gray-600">
                      {event.key}
                    </div>
                    {/* #5723: only when the server says no code sends it; an
                        older server that sends no flag claims nothing. */}
                    {event.sent_by_code === false ? (
                      <div className="text-head-sm-desc mt-1 font-medium text-amber-700 dark:text-amber-600">
                        Not sent yet
                      </div>
                    ) : null}
                  </td>
                  <td className="py-2 pr-4">{event.category}</td>
                  <td className="py-2 pr-4">{event.channels.join(", ")}</td>
                  <td className="py-2">{event.always_send ? "yes" : "no"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
