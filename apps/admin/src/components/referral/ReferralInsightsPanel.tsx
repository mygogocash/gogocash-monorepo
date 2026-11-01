"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { AdminQueryError } from "@/components/common/AdminQueryError";
import {
  DashboardInsightRangeControl,
  insightRangeLabel,
} from "@/components/ecommerce/DashboardInsightRangeControl";
import {
  REFERRAL_SECTION_HEADING,
  REFERRAL_TILE,
  REFERRAL_TILE_FOOT,
  REFERRAL_TILE_LABEL,
  REFERRAL_TILE_VALUE,
} from "@/components/referral/referralTableStyle";
import { getReferralInsights } from "@/lib/api/adminModulesApi";
import type { ReferralInsights } from "@/types/adminModules";
import type { DashboardInsightRangeValue } from "@/types/api";

/**
 * How the referral programme is doing, in five figures (#2609).
 *
 * Nothing in admin reported this before. The money rule changed on 2026-09-10 —
 * 15% of the friend's cashback instead of 10% of the brand's payout, a
 * deliberate increase in what inviters are paid — with no way to tell afterwards
 * whether it worked, and no way to see what it cost.
 *
 * TWO ANCHORS, SAID OUT LOUD. The four people figures count by when the FRIEND
 * JOINED; Bonus paid counts by the day each paid bonus was paid. They answer
 * different questions and one window cannot serve both — a friend who joined in May
 * and shopped in September costs September's budget and belongs to May's cohort.
 * The money tile opens the payout ledger, which windows on the same rule, so
 * anchoring it on the join date would hand an operator a total the screen
 * behind it contradicts. The line under the heading says which is which.
 *
 * EXPECT ZERO MONEY. The payout engine is still gated off in production, so
 * Bonus paid reads 0 until the switch is thrown. That is the panel working: the
 * reporting goes in before the spend starts, not after.
 *
 * THAILAND ONLY, like the table below it. A payout row carries no country and
 * no currency, so there is no honest per-market split to offer — see the
 * service, which refuses rather than showing a filtered-looking total.
 */

/** The default window, and the one the dashboard opens on. */
const DEFAULT_RANGE: DashboardInsightRangeValue = "30d";

/** Where the money tile goes. */
const PAYOUT_LEDGER_HREF = "/referral-payouts";

/** #4361: a line under a tile's foot, in the foot's role and colour. */
const TILE_NOTE = "text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400";

/**
 * A figure, its heading and the sentence that stops it being misread.
 *
 * `href` turns the whole tile into a link rather than adding a small "view"
 * control beside it: the tile is already the thing an operator points at, and a
 * second target inside it is a second thing to aim for.
 */
function Tile({
  label,
  value,
  notes = [],
  foot,
  href,
}: {
  label: string;
  value: string;
  /** #4361: lines under the foot, such as money the figure leaves out. */
  notes?: readonly string[];
  foot: string;
  href?: string;
}) {
  const body = (
    <>
      <p className={REFERRAL_TILE_LABEL}>{label}</p>
      <p className={REFERRAL_TILE_VALUE}>{value}</p>
      <p className={REFERRAL_TILE_FOOT}>{foot}</p>
      {notes.map((note) => (
        <p key={note} className={TILE_NOTE}>
          {note}
        </p>
      ))}
    </>
  );
  if (!href) return <div className={REFERRAL_TILE}>{body}</div>;
  return (
    <Link
      href={href}
      className={`${REFERRAL_TILE} hover:border-brand-500 focus-visible:ring-brand-500 dark:hover:border-brand-500 transition focus:outline-none focus-visible:ring-2`}
    >
      {body}
    </Link>
  );
}

/** 18B (#4812, R119): "N taken back" for a count above 0, else nothing. */
function takenBackWords(count: number | undefined): string | null {
  return count !== undefined && count > 0
    ? `${count.toLocaleString()} taken back`
    : null;
}

/**
 * #4361: the paid bonuses Bonus paid (THB only) leaves out, one line each:
 * each other currency in its own money, as the API sends them (A to Z),
 * never added to THB and never converted; then how many have a currency
 * that cannot be read. 18B (#4812, R119): a currency line says how many of
 * its bonuses were taken back; its money stays gross. An unknown currency
 * joins no count, as it joins no total.
 */
function paidApart(data: ReferralInsights | undefined): string[] {
  const lines = (data?.bonusPaidOtherCurrencies ?? []).map((other) => {
    const takenBack = takenBackWords(other.takenBackCount);
    const money = `Also ${other.amount.toLocaleString()} ${other.currency}`;
    return takenBack ? `${money} · ${takenBack}` : money;
  });
  const unknown = data?.bonusPaidCurrencyUnknown ?? 0;
  if (unknown > 0) {
    lines.push(
      `${unknown.toLocaleString()} ${unknown === 1 ? "bonus" : "bonuses"} in an unknown currency`,
    );
  }
  return lines;
}

/**
 * 18B (#4812, R119): how many of the THB bonuses in Bonus paid the clawback
 * took back, so it is the first line under the THB figure and its foot,
 * before any other currency. They stay in Bonus paid, which is gross; no
 * line when none.
 */
function takenBackNote(data: ReferralInsights | undefined): string[] {
  const takenBack = takenBackWords(data?.bonusPaidTakenBack);
  return takenBack ? [takenBack] : [];
}

export default function ReferralInsightsPanel() {
  const [range, setRange] = useState<DashboardInsightRangeValue>(DEFAULT_RANGE);

  const insightsQ = useQuery({
    queryKey: ["admin", "ref", "insights", range],
    queryFn: () => getReferralInsights({ range }),
  });

  const data = insightsQ.data;
  const count = (value: number | undefined) => (value ?? 0).toLocaleString();

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className={REFERRAL_SECTION_HEADING}>Programme performance</h2>
          <p className="text-head-md-desc mt-1 max-w-xl text-gray-600 dark:text-gray-400">
            Counted by when the friend joined — except Paid bonus, which counts
            by the day each bonus was paid. {insightRangeLabel(range)},
            Thailand.
          </p>
        </div>
        <DashboardInsightRangeControl value={range} onChange={setRange} />
      </div>

      {insightsQ.isError ? (
        <div className="mt-4">
          <AdminQueryError
            title="Could not load the referral figures"
            onRetry={() => {
              void insightsQ.refetch();
            }}
          />
        </div>
      ) : (
        <div
          className={`mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 ${
            insightsQ.isLoading ? "animate-pulse" : ""
          }`}
        >
          <Tile
            label="Inviters"
            value={count(data?.inviters)}
            foot="members who invited someone"
          />
          <Tile
            label="Joined friends"
            value={count(data?.friendsJoined)}
            foot="signed up from an invite"
          />
          <Tile
            label="Shopped friends"
            value={count(data?.friendsShopped)}
            foot="of those, have bought something"
          />
          <Tile
            label="Potential"
            value={
              // An em dash, not 0%: nothing was measured, which is a different
              // fact from everybody who joined declining to shop.
              data?.joinToShopPercent === null ||
              data?.joinToShopPercent === undefined
                ? "—"
                : `${data.joinToShopPercent}%`
            }
            foot="shopped after joining"
          />
          <Tile
            label="Paid bonus"
            value={count(data?.bonusPaid)}
            notes={[...takenBackNote(data), ...paidApart(data)]}
            foot={`${data?.currency ?? "THB"} · opens the payouts list`}
            href={PAYOUT_LEDGER_HREF}
          />
        </div>
      )}
    </section>
  );
}
