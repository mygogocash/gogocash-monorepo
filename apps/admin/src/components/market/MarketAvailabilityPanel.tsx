"use client";

import React, { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

import NoData from "@/components/common/NoData";
import Switch from "@/components/form/switch/Switch";
import apiClient, {
  type MarketAvailabilityRecord,
  type MarketAvailabilityView,
} from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

const MARKET_LABEL: Readonly<Record<string, string>> = {
  TH: "Thailand",
  VN: "Vietnam",
  PH: "Philippines",
  LA: "Laos",
};

const MARKET_FLAG: Readonly<Record<string, string>> = {
  TH: "🇹🇭",
  VN: "🇻🇳",
  PH: "🇵🇭",
  LA: "🇱🇦",
};

/** The home market cannot be closed — registration falls back to it. */
const HOME_MARKET = "TH";

function recordFor(
  view: MarketAvailabilityView,
  market: string,
): MarketAvailabilityRecord | undefined {
  return view.recorded.find((row) => row.market === market);
}

function provenance(record: MarketAvailabilityRecord | undefined): string {
  if (!record) return "default — no row recorded";
  const when = record.updated_at
    ? new Date(record.updated_at).toLocaleString()
    : "unknown time";
  return `set by ${record.updated_by ?? "unknown"} · ${when}`;
}

export default function MarketAvailabilityPanel() {
  const [view, setView] = useState<MarketAvailabilityView | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [savingMarket, setSavingMarket] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setView(await apiClient.getMarketAvailability());
      setFailed(false);
    } catch (error) {
      // A failed read means the state is UNKNOWN. Showing an empty table would
      // read as "every market closed", which is a different and alarming claim.
      devError("market availability load failed", error);
      setFailed(true);
      setView(null);
      toast.error(getApiErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (
      market: string,
      patch: { launched?: boolean; withdrawalsEnabled?: boolean },
    ) => {
      setSavingMarket(market);
      try {
        setView(await apiClient.updateMarketAvailability({ market, ...patch }));
        toast.success(`${market} updated`);
      } catch (error) {
        devError("market availability save failed", error);
        // Re-read rather than trusting local state: the server may have refused
        // for a reason the panel does not model (the home-market 409), and the
        // switch must end up showing what is actually stored.
        toast.error(getApiErrorMessage(error));
        await load();
      } finally {
        setSavingMarket(null);
      }
    },
    [load],
  );

  const onLaunchToggle = useCallback(
    (market: string, next: boolean) => {
      if (!next) {
        const ok = window.confirm(
          `Close ${MARKET_LABEL[market] ?? market} to new accounts?\n\n` +
            `Accounts declaring this market will be placed in ${HOME_MARKET} instead. ` +
            `Existing accounts keep their placement — closing a market does not move anyone.`,
        );
        if (!ok) return;
      }
      void save(market, { launched: next });
    },
    [save],
  );

  const onWithdrawalToggle = useCallback(
    (market: string, next: boolean) => {
      if (next) {
        // Releasing a brake is the dangerous direction: it opens payout intake.
        const ok = window.confirm(
          `Resume withdrawals for ${MARKET_LABEL[market] ?? market}?\n\n` +
            `This opens payout intake for that market. Confirm the market has a fee rule ` +
            `and that its end-to-end withdrawal has been proven first.`,
        );
        if (!ok) return;
      }
      void save(market, { withdrawalsEnabled: next });
    },
    [save],
  );

  if (loading && !view) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Loading market availability…
        </p>
      </div>
    );
  }

  if (failed || !view) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <NoData title="Could not read market availability">
          The current state is unknown. Do not assume markets are closed or
          payouts are paused — retry, and escalate if this persists.
        </NoData>
        <button
          type="button"
          onClick={() => void load()}
          className="bg-brand-500 mt-4 rounded-lg px-4 py-2 text-sm font-medium text-white"
        >
          Try again
        </button>
      </div>
    );
  }

  const markets = Object.keys(view.availability);

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
        <p className="font-semibold">
          These switches are recorded but not yet enforced.
        </p>
        <p className="mt-1">
          The withdraw gate and registration still read the{" "}
          <code>LAUNCHED_MARKETS</code> and{" "}
          <code>WITHDRAWAL_REQUESTS_ENABLED_&lt;MARKET&gt;</code> environment
          variables. Until that switch ships, use this page to review what the
          database will enforce and compare it against the environment — a
          mismatch here is the thing to fix before the cutover.
        </p>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left dark:border-gray-800">
              <th className="px-6 py-4 font-medium text-gray-500 dark:text-gray-400">
                Market
              </th>
              <th className="px-6 py-4 font-medium text-gray-500 dark:text-gray-400">
                Open to new accounts
              </th>
              <th className="px-6 py-4 font-medium text-gray-500 dark:text-gray-400">
                Withdrawals
              </th>
            </tr>
          </thead>
          <tbody>
            {markets.map((market) => {
              const state = view.availability[market];
              const record = recordFor(view, market);
              const isHome = market === HOME_MARKET;
              const busy = savingMarket === market;
              return (
                <tr
                  key={market}
                  className="border-b border-gray-100 last:border-0 dark:border-gray-800"
                >
                  <td className="px-6 py-5">
                    <div className="font-medium text-gray-800 dark:text-white/90">
                      {MARKET_FLAG[market] ?? "🏳️"}{" "}
                      {MARKET_LABEL[market] ?? market} ({market})
                      {isHome ? (
                        <span className="ml-2 rounded bg-gray-100 px-2 py-0.5 text-xs font-normal text-gray-600 dark:bg-white/10 dark:text-gray-300">
                          home
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      {provenance(record)}
                    </div>
                  </td>
                  <td className="px-6 py-5">
                    <Switch
                      label={state.launched ? "Open" : "Closed"}
                      ariaLabel={`${market} open to new accounts`}
                      checked={state.launched}
                      disabled={busy || isHome}
                      onChange={(next) => onLaunchToggle(market, next)}
                    />
                    {isHome ? (
                      <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        The home market cannot be closed — unplaceable accounts
                        fall back to it.
                      </div>
                    ) : null}
                  </td>
                  <td className="px-6 py-5">
                    <Switch
                      label={
                        state.withdrawalsEnabled
                          ? "Running"
                          : "Paused (brake on)"
                      }
                      ariaLabel={`${market} withdrawals`}
                      checked={state.withdrawalsEnabled}
                      disabled={busy}
                      onChange={(next) => onWithdrawalToggle(market, next)}
                    />
                    {!state.launched && state.withdrawalsEnabled ? (
                      <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        No effect while the market is closed — a closed market
                        refuses payouts regardless.
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
