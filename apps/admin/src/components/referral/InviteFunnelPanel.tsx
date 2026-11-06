"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { AdminQueryError } from "@/components/common/AdminQueryError";
import {
  DashboardInsightRangeControl,
  insightRangeLabel,
} from "@/components/ecommerce/DashboardInsightRangeControl";
import {
  REFERRAL_SECTION_HEADING,
  REFERRAL_TBODY,
  REFERRAL_TD,
  REFERRAL_TH,
  REFERRAL_THEAD,
  REFERRAL_TILE,
  REFERRAL_TILE_FOOT,
  REFERRAL_TILE_LABEL,
  REFERRAL_TILE_VALUE,
  REFERRAL_TR,
  REFERRAL_TABLE,
} from "@/components/referral/referralTableStyle";
import { getReferralFunnel } from "@/lib/api/adminModulesApi";
import type { ReferralFunnelStep } from "@/types/adminModules";
import type { DashboardInsightRangeValue } from "@/types/api";
import {
  REFERRAL_DEVICE_LABELS,
  REFERRAL_STEP_LABELS,
} from "@/components/referral/referralFunnelLabels";

/**
 * Where an invited friend stops (A1).
 *
 * `ReferralInsightsPanel` counts MEMBERS — people who already joined. This
 * counts the journey before that, including everyone who never arrived, which
 * is the half the programme was blind to: a friend who opened a link and gave
 * up left no trace anywhere we owned, so "where does the flow die" had no
 * answer at all.
 *
 * EXPECT ZEROS. Recording is opt-in on the API and is off everywhere but a
 * local machine, because these rows describe people who have no account and
 * have agreed to nothing. The banner says so rather than letting an empty
 * screen read as a broken one — an operator who cannot tell "nothing happened"
 * from "nothing is being measured" will eventually act on the wrong one.
 */

const DEFAULT_RANGE: DashboardInsightRangeValue = "30d";

/**
 * The two ends of the headline, each pinned to its step by name, as the API
 * pins them (referral-funnel.ts: FIRST_STEP and JOINED_STEP), never to a place
 * in the list. Since #2761 the list runs on past the account to the first
 * approved purchase, so the last step counts friends who bought something,
 * not friends who joined (#5362).
 */
const OPENED_STEP = "link_opened";
const JOINED_STEP = "signup_completed";

/** A step the answer leaves out reached nobody, as the API reads one: 0. */
function reachedOf(steps: readonly ReferralFunnelStep[], name: string): number {
  return steps.find((row) => row.step === name)?.reached ?? 0;
}

function count(value: number | null | undefined): string {
  return (value ?? 0).toLocaleString();
}

/** An em dash, never 0%: nothing was measured, which is a different fact. */
function percent(value: number | null | undefined): string {
  return typeof value === "number" ? `${value}%` : "—";
}

function formatDay(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "—"
    : parsed.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

export default function InviteFunnelPanel() {
  const [range, setRange] = useState<DashboardInsightRangeValue>(DEFAULT_RANGE);

  const funnelQ = useQuery({
    queryKey: ["admin", "ref", "funnel", range],
    queryFn: () => getReferralFunnel({ range }),
  });

  const data = funnelQ.data;
  const steps = data?.steps ?? [];
  const opened = reachedOf(steps, OPENED_STEP);
  const joined = reachedOf(steps, JOINED_STEP);
  // The widest bar is the first step, so every later bar reads as a share of
  // the people who actually arrived rather than of an invisible maximum.
  const widthOf = (reached: number) =>
    opened > 0 ? Math.max(1, Math.round((reached / opened) * 100)) : 0;

  const worstLoss = steps.reduce(
    (worst, step) => ((step.lost ?? 0) > worst ? (step.lost ?? 0) : worst),
    0,
  );

  if (funnelQ.isError) {
    return (
      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <AdminQueryError
          title="Could not load the invite funnel"
          onRetry={() => {
            void funnelQ.refetch();
          }}
        />
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h2 className={REFERRAL_SECTION_HEADING}>Where they stop</h2>
            <p className="text-head-md-desc mt-1 max-w-xl text-gray-600 dark:text-gray-400">
              Each bar is how many people got that far.{" "}
              {insightRangeLabel(range)}, Thailand. A friend&rsquo;s record
              deletes itself 90 days after their last click; the counts below
              stay.
            </p>
          </div>
          <DashboardInsightRangeControl value={range} onChange={setRange} />
        </div>

        <div
          className={`mt-5 space-y-1 ${funnelQ.isLoading ? "animate-pulse" : ""}`}
        >
          {steps.map((step) => (
            <div key={step.step}>
              {step.lost === null ? null : (
                <div className="ml-1 flex items-center gap-2 border-l-2 border-dashed border-gray-200 py-1 pl-3 dark:border-gray-800">
                  <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                    lost{" "}
                    <span className="font-semibold text-red-500 tabular-nums">
                      {count(step.lost)}
                    </span>{" "}
                    · {percent(step.lostPercent)}
                  </span>
                  {worstLoss > 0 && step.lost === worstLoss ? (
                    <span className="text-head-sm-desc rounded-full bg-gray-100 px-2 py-0.5 font-semibold text-red-500 dark:bg-white/[0.02]">
                      biggest loss
                    </span>
                  ) : null}
                </div>
              )}
              <div className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 py-2">
                <div className="min-w-0">
                  <p className="text-head-sm mb-1.5 font-medium text-gray-900 dark:text-white">
                    {REFERRAL_STEP_LABELS[step.step] ?? step.step}
                  </p>
                  <div className="h-2.5 overflow-hidden rounded-full bg-gray-100 dark:bg-white/[0.02]">
                    <div
                      className="bg-brand-500 h-full rounded-full"
                      style={{ width: `${widthOf(step.reached)}%` }}
                    />
                  </div>
                </div>
                <p className={`${REFERRAL_TILE_VALUE} mt-0 text-right`}>
                  {count(step.reached)}
                </p>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 flex flex-wrap gap-x-8 gap-y-3 border-t border-gray-200 pt-4 dark:border-gray-800">
          <div>
            <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
              Opened to account
            </p>
            <p className="text-head-md font-semibold text-gray-900 tabular-nums dark:text-white">
              {percent(opened > 0 ? Math.round((joined / opened) * 100) : null)}
            </p>
          </div>
          <div>
            <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
              Friends gained
            </p>
            <p className="text-head-md font-semibold text-gray-900 tabular-nums dark:text-white">
              {count(joined)}
            </p>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <h2 className={REFERRAL_SECTION_HEADING}>By device</h2>
          <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
            Is it only breaking on one kind of phone?
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className={REFERRAL_TABLE}>
              <thead className={REFERRAL_THEAD}>
                <tr>
                  <th className={REFERRAL_TH}>Device</th>
                  <th className={`${REFERRAL_TH} text-right`}>Opened</th>
                  <th className={`${REFERRAL_TH} text-right`}>Joined</th>
                  <th className={`${REFERRAL_TH} text-right`}>Rate</th>
                </tr>
              </thead>
              <tbody className={REFERRAL_TBODY}>
                {(data?.devices ?? []).length === 0 ? (
                  <tr>
                    <td
                      className={`${REFERRAL_TD} text-head-md-desc text-gray-600 dark:text-gray-400`}
                      colSpan={4}
                    >
                      Nothing recorded yet.
                    </td>
                  </tr>
                ) : (
                  (data?.devices ?? []).map((row) => (
                    <tr className={REFERRAL_TR} key={row.device}>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-gray-900 dark:text-white`}
                      >
                        {REFERRAL_DEVICE_LABELS[row.device] ?? row.device}
                      </td>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-right text-gray-900 tabular-nums dark:text-white`}
                      >
                        {count(row.opened)}
                      </td>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-right text-gray-900 tabular-nums dark:text-white`}
                      >
                        {count(row.joined)}
                      </td>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-right font-semibold text-gray-900 tabular-nums dark:text-white`}
                      >
                        {percent(row.joinPercent)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <h2 className={REFERRAL_SECTION_HEADING}>Links that go nowhere</h2>
          <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
            Opened, but the friend was never shown who invited them. Usually a
            code mistyped on a poster, cut short by a chat app, or a closed
            account.
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className={REFERRAL_TABLE}>
              <thead className={REFERRAL_THEAD}>
                <tr>
                  <th className={REFERRAL_TH}>Code</th>
                  <th className={`${REFERRAL_TH} text-right`}>Opened</th>
                  <th className={`${REFERRAL_TH} text-right`}>Worked</th>
                  <th className={`${REFERRAL_TH} text-right`}>Dead</th>
                </tr>
              </thead>
              <tbody className={REFERRAL_TBODY}>
                {(data?.deadLinks ?? []).length === 0 ? (
                  <tr>
                    <td
                      className={`${REFERRAL_TD} text-head-md-desc text-gray-600 dark:text-gray-400`}
                      colSpan={4}
                    >
                      No dead links found.
                    </td>
                  </tr>
                ) : (
                  (data?.deadLinks ?? []).map((row) => (
                    <tr className={REFERRAL_TR} key={row.referralCode}>
                      <td
                        className={`${REFERRAL_TD} text-head-sm font-medium tracking-wider text-gray-900 dark:text-white`}
                      >
                        {row.referralCode}
                      </td>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-right text-gray-900 tabular-nums dark:text-white`}
                      >
                        {count(row.opened)}
                      </td>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-right text-gray-900 tabular-nums dark:text-white`}
                      >
                        {count(row.shown)}
                      </td>
                      <td
                        className={`${REFERRAL_TD} text-head-sm text-right font-semibold text-red-500 tabular-nums`}
                      >
                        {percent(row.deadPercent)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h2 className={REFERRAL_SECTION_HEADING}>What we are holding</h2>
        <p className="text-head-md-desc mt-1 max-w-xl text-gray-600 dark:text-gray-400">
          Proof the 90 days is really happening, not just promised.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div className={REFERRAL_TILE}>
            <p className={REFERRAL_TILE_LABEL}>Visitor records held</p>
            <p className={REFERRAL_TILE_VALUE}>
              {count(data?.holding.visitors)}
            </p>
            <p className={REFERRAL_TILE_FOOT}>
              friends who have not created an account
            </p>
          </div>
          <div className={REFERRAL_TILE}>
            <p className={REFERRAL_TILE_LABEL}>Next deletion</p>
            <p className={REFERRAL_TILE_VALUE}>
              {formatDay(data?.holding.nextDeletion ?? null)}
            </p>
            <p className={REFERRAL_TILE_FOOT}>
              90 days after that friend&rsquo;s last click
            </p>
          </div>
          <div className={REFERRAL_TILE}>
            <p className={REFERRAL_TILE_LABEL}>Counts kept</p>
            <p className={REFERRAL_TILE_VALUE}>Always</p>
            <p className={REFERRAL_TILE_FOOT}>nothing in them names a person</p>
          </div>
        </div>
      </section>
    </div>
  );
}
