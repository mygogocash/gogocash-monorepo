"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import React, {
  startTransition,
  useCallback,
  useEffect,
  useState,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import CmsMarketScopeBar from "@/components/market/CmsMarketScopeBar";
import { fetchAdminAppOpenPopups } from "@/lib/appOpenPopupApi";
import {
  appOpenPopupPlatformsLabel,
  popupTimezoneForAdminMarket,
  popupTimezoneLabel,
  resolveAppOpenPopupUiStatus,
  summarizeAppOpenPopupStatuses,
} from "@/lib/appOpenPopupUiStatus";
import { devApiError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import { type AppOpenPopup } from "@gogocash/contracts";

/**
 * Read-only status view of the app-open modal popup set, straight from
 * `GET /admin/app-open-popups`.
 *
 * There is deliberately no history here: the API stores the CURRENT set only,
 * so the honest question this table answers is "which popups are live right
 * now, and which are waiting, need artwork, or expired".
 */

function scheduleSummary(popup: AppOpenPopup): string {
  const start = popup.startDate.trim();
  const startPart = start ? `Starts ${start}` : "Start: not set";
  if (popup.endForever) return `${startPart} · End: forever`;
  const end = popup.endDate.trim();
  return end ? `${startPart} · Ends ${end}` : `${startPart} · End: not set`;
}

function thumbnailUrl(popup: AppOpenPopup): string {
  return popup.imageMobile.trim() || popup.imageDesktop.trim();
}

export default function AppOpenPopupStatusTable() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const timezone = popupTimezoneForAdminMarket(market);
  const [popups, setPopups] = useState<AppOpenPopup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPopups(await fetchAdminAppOpenPopups(market));
    } catch (err: unknown) {
      devApiError("App-open popup status load failed:", err, "Load failed");
      setPopups([]);
      setError(
        getApiErrorMessage(
          err,
          "Couldn't load the modal popup configuration. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [market]);

  useEffect(() => {
    startTransition(() => {
      void load();
    });
  }, [load]);

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200"
      >
        <p className="font-medium">Couldn&rsquo;t load modal popups</p>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-2 font-medium underline"
        >
          Try again
        </button>
      </div>
    );
  }

  const now = new Date();
  const summary = summarizeAppOpenPopupStatuses(popups, now, timezone);

  return (
    <div className="space-y-3">
      <CmsMarketScopeBar
        pathname={pathname ?? "/banner/popup-history"}
        search={searchParams.toString()}
        market={market}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {loading
            ? "Loading…"
            : `${popups.length} popup${popups.length === 1 ? "" : "s"} configured · ${summary.active} customer-visible · ${summary.needsImage} needs image · ${summary.scheduled} scheduled — ${popupTimezoneLabel(timezone)}`}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="text-brand-600 dark:text-brand-400 text-sm font-medium hover:underline"
        >
          Refresh
        </button>
      </div>

      {!loading && popups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400">
          No modal popups are configured. Add one on{" "}
          <strong>Modal popups</strong> and save it — the set is stored on the
          server, so it is the same for every admin.
        </div>
      ) : null}

      {popups.length > 0 ? (
        <div
          className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-gray-200 dark:border-gray-800`}
        >
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-white/[0.02]">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Order
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Artwork
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Status
                </th>
                <th className="text-head-sm-desc px-4 py-3 text-left font-medium tracking-wide text-gray-600 uppercase dark:text-gray-400">
                  Shows on
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Schedule
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Duration
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Redirect link
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
              {popups.map((popup) => {
                const { status, badgeClass } = resolveAppOpenPopupUiStatus(
                  popup,
                  now,
                  timezone,
                );
                const thumb = thumbnailUrl(popup);
                return (
                  <tr key={popup.id}>
                    <td className="px-4 py-3 text-sm whitespace-nowrap text-gray-800 dark:text-gray-200">
                      {popup.order}
                    </td>
                    <td className="px-4 py-3 text-sm whitespace-nowrap">
                      {thumb ? (
                        <RemoteOrBlobImage
                          src={thumb}
                          alt={`Popup ${popup.order} artwork`}
                          width={80}
                          height={48}
                          className="h-12 w-20 rounded border border-gray-200 object-cover dark:border-gray-600"
                        />
                      ) : (
                        <span className="text-xs text-gray-400 dark:text-gray-500">
                          No image
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm whitespace-nowrap">
                      <span className={badgeClass}>{status}</span>
                    </td>
                    <td className="text-head-sm px-4 py-3 whitespace-nowrap text-gray-800 dark:text-gray-300">
                      {appOpenPopupPlatformsLabel(popup.platforms)}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">
                      {scheduleSummary(popup)}
                    </td>
                    <td className="px-4 py-3 text-sm whitespace-nowrap text-gray-700 dark:text-gray-300">
                      {popup.duration}
                    </td>
                    <td className="text-brand-600 dark:text-brand-400 px-4 py-3 text-sm break-all">
                      {popup.link ? (
                        <a
                          href={popup.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline"
                        >
                          {popup.link}
                        </a>
                      ) : (
                        <span className="text-gray-400 dark:text-gray-500">
                          No redirect link
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
