"use client";

import React, {
  startTransition,
  useCallback,
  useEffect,
  useState,
} from "react";

import { useSearchParams } from "next/navigation";

import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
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

function publicAppOpenPopupsFeedUrl(market: string): string {
  const base = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");
  const path = base ? `${base}/app-open-popups` : "/app-open-popups";
  if (!market || market === "TH") return path;
  return `${path}?country=${encodeURIComponent(market)}`;
}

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

/**
 * Compact “what customers see right now” strip for the Modal popups edit page.
 */
export default function AppOpenPopupLiveStrip() {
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
      devApiError("App-open popup live strip load failed:", err, "Load failed");
      setPopups([]);
      setError(
        getApiErrorMessage(
          err,
          "Couldn't load live popup status. Refresh to try again.",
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

  // eslint-disable-next-line react-hooks/purity -- popup status is judged at the current time
  const now = new Date();
  const summary = summarizeAppOpenPopupStatuses(popups, now, timezone);
  const publicFeedUrl = publicAppOpenPopupsFeedUrl(market);

  return (
    <section
      aria-labelledby="app-open-popup-live-title"
      className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 sm:p-5 dark:border-emerald-900/40 dark:bg-emerald-950/20"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3
            id="app-open-popup-live-title"
            className="text-base font-semibold text-gray-900 dark:text-white"
          >
            Live right now
          </h3>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Customer-visible = enabled + in schedule (
            {popupTimezoneLabel(timezone)}) + at least one image. Empty artwork
            never shows in the app.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <a
            href={publicFeedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-brand-600 dark:text-brand-400 font-medium hover:underline"
          >
            Open public feed
          </a>
          <button
            type="button"
            onClick={() => void load()}
            className="text-brand-600 dark:text-brand-400 font-medium hover:underline"
          >
            Refresh
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      ) : null}

      <p className="mt-3 text-sm font-medium text-gray-800 dark:text-gray-200">
        {loading
          ? "Loading…"
          : `${summary.active} customer-visible · ${summary.needsImage} needs image · ${summary.scheduled} scheduled`}
      </p>

      {!loading && popups.length === 0 ? (
        <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
          No popups saved. Customers see nothing on app open.
        </p>
      ) : null}

      {popups.length > 0 ? (
        <ul className="mt-4 space-y-3">
          {popups.map((popup) => {
            const { status, badgeClass } = resolveAppOpenPopupUiStatus(
              popup,
              now,
              timezone,
            );
            const thumb = thumbnailUrl(popup);
            return (
              <li
                key={popup.id}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2.5 dark:border-gray-800 dark:bg-white/[0.03]"
              >
                {thumb ? (
                  <RemoteOrBlobImage
                    src={thumb}
                    alt={`Popup ${popup.order} artwork`}
                    width={72}
                    height={44}
                    className="h-11 w-[4.5rem] rounded border border-gray-200 object-cover dark:border-gray-600"
                  />
                ) : (
                  <span className="flex h-11 w-[4.5rem] items-center justify-center rounded border border-dashed border-gray-300 text-[10px] text-gray-400 dark:border-gray-600">
                    No image
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      Popup {popup.order}
                    </span>
                    <span className={badgeClass}>{status}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                    {scheduleSummary(popup)}
                    {popup.link ? ` · ${popup.link}` : " · No redirect link"}
                  </p>
                  <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
                    Shows on: {appOpenPopupPlatformsLabel(popup.platforms)}
                  </p>
                  {status === "Needs image" ? (
                    <p className="mt-0.5 text-xs text-rose-700 dark:text-rose-300">
                      Won&rsquo;t show until artwork is uploaded and saved.
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
