"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import React, { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

import { HOME_MARKET, type WithdrawMarket } from "@gogocash/contracts";

import NoData from "@/components/common/NoData";
import Switch from "@/components/form/switch/Switch";
import { countryCodeToFlagEmoji } from "@/data/feeCountrySelectOptions";
import apiClient, {
  type MarketAvailabilityRecord,
  type MarketAvailabilityView,
  type MarketReadiness,
} from "@/lib/api";
import { formatDateTime } from "@/lib/dateFormat";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { marketDisplayName, orderedMarketCodes } from "@/lib/marketFilter";

/** One row per readiness state, so a new state is a type error, not a fallthrough. */
export const FEE_RULE_CELL: Record<
  MarketReadiness["feeRule"],
  { className: string; label: string }
> = {
  ready: {
    className: "text-green-600 dark:text-green-400",
    label: "Authored",
  },
  "lane-default": {
    className: "text-green-600 dark:text-green-400",
    label: "USD lane default",
  },
  "not-required": {
    className: "text-gray-500 dark:text-gray-400",
    label: "Global lane",
  },
  missing: {
    className: "font-medium text-red-600 dark:text-red-400",
    label: "Missing",
  },
};

function recordFor(
  view: MarketAvailabilityView,
  market: string,
): MarketAvailabilityRecord | undefined {
  return view.recorded.find((row) => row.market === market);
}

function readinessFor(
  view: MarketAvailabilityView,
  market: string,
): MarketReadiness | undefined {
  return view.readiness?.find((row) => row.market === market);
}

function provenance(record: MarketAvailabilityRecord | undefined): string {
  if (!record) return "default — no row recorded";
  const base = `set by ${record.updated_by ?? "unknown"} · ${formatDateTime(
    record.updated_at,
  )}`;
  const reason = record.hold_reason?.trim();
  return reason ? `${base} · hold: ${reason}` : base;
}

export default function MarketAvailabilityPanel({
  focusMarket,
}: {
  focusMarket?: WithdrawMarket;
} = {}) {
  // `view === null` IS the failure state — a second `failed` boolean would be
  // two variables that must be updated together on every path.
  const [view, setView] = useState<MarketAvailabilityView | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingMarket, setSavingMarket] = useState<string | null>(null);

  // Both load paths share these, so the "read failed → state is UNKNOWN" branch
  // exists once. It is the branch the whole screen's safety story rests on.
  const applyFailure = useCallback((error: unknown) => {
    devError("market availability load failed", error);
    setView(null);
    toast.error(getApiErrorMessage(error));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setView(await apiClient.getMarketAvailability());
    } catch (error) {
      applyFailure(error);
    } finally {
      setLoading(false);
    }
  }, [applyFailure]);

  // Inlined rather than calling `load()`: that helper sets state synchronously
  // before its first await, which `react-hooks/set-state-in-effect` refuses.
  // Same async-IIFE-with-cancel-flag shape as FeeForm. `loading` already starts
  // true, so there is no state to set before the request.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.getMarketAvailability();
        if (!cancelled) setView(next);
      } catch (error) {
        if (!cancelled) applyFailure(error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyFailure]);

  const save = useCallback(
    async (
      market: string,
      patch: {
        launched?: boolean;
        withdrawalsEnabled?: boolean;
        holdReason?: string;
      },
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

  const askHoldReason = useCallback((label: string): string | null => {
    const reason = window.prompt(
      `${label}\n\nReason (saved to Platform activity):`,
    );
    if (reason === null) return null;
    const trimmed = reason.trim();
    if (!trimmed) {
      toast.error("Enter a reason before confirming.");
      return null;
    }
    return trimmed;
  }, []);

  const onLaunchToggle = useCallback(
    (market: WithdrawMarket, next: boolean) => {
      if (!next) {
        const ok = window.confirm(
          `Close ${marketDisplayName(market)} to new accounts?\n\n` +
            `Accounts declaring this market will be placed in ${HOME_MARKET} instead. ` +
            `Existing accounts keep their placement — closing a market does not move anyone.`,
        );
        if (!ok) return;
        const holdReason = askHoldReason(
          `Why is ${marketDisplayName(market)} closing to new accounts?`,
        );
        if (!holdReason) return;
        void save(market, { launched: next, holdReason });
        return;
      }
      void save(market, { launched: next });
    },
    [askHoldReason, save],
  );

  const onWithdrawalToggle = useCallback(
    (market: WithdrawMarket, next: boolean) => {
      if (next) {
        // Releasing a brake is the dangerous direction: it opens payout intake.
        const ok = window.confirm(
          `Resume withdrawals for ${marketDisplayName(market)}?\n\n` +
            `This opens payout intake for that market. Confirm the market has a fee rule ` +
            `and that its end-to-end withdrawal has been proven first.`,
        );
        if (!ok) return;
        void save(market, { withdrawalsEnabled: next });
        return;
      }
      const ok = window.confirm(
        `Pause withdrawals for ${marketDisplayName(market)}?\n\n` +
          `Payout intake for that market stops until you resume it.`,
      );
      if (!ok) return;
      const holdReason = askHoldReason(
        `Why are ${marketDisplayName(market)} withdrawals on hold?`,
      );
      if (!holdReason) return;
      void save(market, { withdrawalsEnabled: next, holdReason });
    },
    [askHoldReason, save],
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

  if (!view) {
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

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-600 dark:border-gray-800 dark:bg-white/[0.03] dark:text-gray-300">
        <p className="font-semibold text-gray-800 dark:text-white/90">
          These switches take effect immediately.
        </p>
        <p className="mt-1">
          Registration reads them when placing a new account, and the withdraw
          gate reads them on every payout request — no redeploy is involved.
          Closing a market stops new accounts being placed in it but does not
          move the accounts already there. The home market cannot be closed,
          because every account that cannot be placed elsewhere falls back to
          it.
        </p>
      </div>

      <div
        className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]`}
      >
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
              <th className="px-6 py-4 font-medium text-gray-500 dark:text-gray-400">
                Fee rule
              </th>
              <th className="px-6 py-4 font-medium text-gray-500 dark:text-gray-400">
                Legal
              </th>
            </tr>
          </thead>
          <tbody>
            {(focusMarket
              ? [focusMarket]
              : orderedMarketCodes(Object.keys(view.availability))
            ).map((market) => {
              const state = view.availability[market];
              const record = recordFor(view, market);
              const readiness = readinessFor(view, market);
              const feeCell = readiness
                ? FEE_RULE_CELL[readiness.feeRule]
                : undefined;
              const feeMissing = readiness?.feeRule === "missing";
              const isHome = market === HOME_MARKET;
              const busy = savingMarket === market;
              return (
                <tr
                  key={market}
                  className="border-b border-gray-100 last:border-0 dark:border-gray-800"
                >
                  <td className="px-6 py-5">
                    <div className="font-medium text-gray-800 dark:text-white/90">
                      {countryCodeToFlagEmoji(market)}{" "}
                      {marketDisplayName(market)} ({market})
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
                    {isHome ? (
                      // A DISABLED switch is the wrong control here: the greyed
                      // track hides the checked colour, so a permanently-open
                      // market reads as closed at a glance — on a screen that
                      // governs payouts. A static badge cannot be misread.
                      <>
                        <span
                          className="inline-flex items-center gap-2 rounded-full bg-green-50 px-3 py-1 text-sm font-medium text-green-700 dark:bg-green-500/15 dark:text-green-400"
                          aria-label={`${market} is permanently open to new accounts`}
                        >
                          Open · locked
                        </span>
                        <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                          The home market cannot be closed — unplaceable
                          accounts fall back to it.
                        </div>
                      </>
                    ) : (
                      <Switch
                        label={state.launched ? "Open" : "Closed"}
                        ariaLabel={`${market} open to new accounts`}
                        checked={state.launched}
                        disabled={busy}
                        onChange={(next) => onLaunchToggle(market, next)}
                      />
                    )}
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
                      disabled={
                        busy || (feeMissing && !state.withdrawalsEnabled)
                      }
                      onChange={(next) => onWithdrawalToggle(market, next)}
                    />
                    {!state.launched && state.withdrawalsEnabled ? (
                      <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        No effect while the market is closed — a closed market
                        refuses payouts regardless.
                      </div>
                    ) : null}
                  </td>
                  <td className="px-6 py-5">
                    {feeCell ? (
                      <span className={feeCell.className}>
                        {feeCell.label}
                        {readiness?.feeRuleCurrency
                          ? ` (${readiness.feeRuleCurrency})`
                          : ""}
                      </span>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                    {feeMissing ? (
                      <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {state.launched
                          ? "Open with no withdrawal fee rule. Author one in Fee Structure before releasing this market's brake."
                          : "No USD withdraw fee rule. Author one in Fee Structure to resume withdrawals."}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-6 py-5">
                    {readiness ? (
                      <span className="text-gray-600 dark:text-gray-300">
                        {readiness.legalVariants > 0
                          ? `${readiness.legalVariants} variant${readiness.legalVariants === 1 ? "" : "s"}`
                          : "Base documents"}
                      </span>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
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
