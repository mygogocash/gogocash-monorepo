"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  universalSearch,
  type UniversalSearchChain,
  type UniversalSearchMatchKind,
  type UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { withdrawStatusLabel } from "@/lib/withdrawRowDisplay";
import {
  claimSearchHref,
  conversionSearchHref,
  memberSearchHref,
  payoutHref,
} from "@/lib/globalDashboardSearch";

const RESULTS_LIMIT = 10;

const HOW_TO_SEARCH =
  "Search by a member's id, email or phone number; a partner record (conversion) id; a claim id; an order number; a tap id (t_…); or a payout id. Matches are exact.";

const MATCH_LABEL: Record<UniversalSearchMatchKind, string> = {
  member: "member",
  partner_record: "partner record",
  claim: "claim",
  order_number: "order number on a claim",
  order_key: "order number on a partner record",
  tap: "tap",
  payout: "payout",
};

type Props = {
  query: string;
};

/**
 * #3132 — the linked chain for one query, read-only: member, partner records,
 * claims, taps, payouts and compensations. Each row but a compensation opens
 * the screen that already shows it. A compensation has no screen of its own
 * (the member's wallet lists it), so its row carries no link.
 */
export default function UniversalSearchResults({ query }: Props) {
  const trimmed = query.trim();
  if (!trimmed) {
    return (
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        {HOW_TO_SEARCH} Type it in the search box at the top.
      </p>
    );
  }
  // Remount on query change so loading starts true without a sync setState.
  return <UniversalSearchResultsLoaded key={trimmed} query={trimmed} />;
}

function UniversalSearchResultsLoaded({ query }: { query: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UniversalSearchResult | null>(null);

  // Same async-IIFE shape as MarketAvailabilityPanel: no sync setState before
  // the first await (`react-hooks/set-state-in-effect`).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await universalSearch(query, { limit: RESULTS_LIMIT });
        if (!cancelled) setResult(data);
      } catch (err: unknown) {
        if (!cancelled) {
          setError(getApiErrorMessage(err, "Search failed. Try again."));
          setResult(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [query]);

  if (loading) {
    return (
      <p
        className="text-head-sm text-gray-600 dark:text-gray-400"
        role="status"
      >
        Searching…
      </p>
    );
  }

  if (error) {
    return (
      <p className="text-head-sm text-red-500" role="alert">
        {error}
      </p>
    );
  }

  if (!result) return null;

  const notices: string[] = [];
  if (result.searched_as.includes("order_number")) {
    notices.push(
      result.order_key_unavailable
        ? "Order numbers are matched on missing-order claims. To find an order nobody claimed, search its partner record (conversion) id or its member."
        : "Order numbers are matched on partner records and on missing-order claims. If an order does not show (an older order, or one from a partner that sends no order number), search its partner record (conversion) id or its member.",
    );
  }
  if (result.claims_unavailable) {
    notices.push(
      "Claims could not be read just now; they are not shown. Try again in a moment.",
    );
  }
  if (result.taps_unavailable) {
    notices.push("Taps could not be read just now; they are not shown.");
  }
  if (result.compensations_hidden) {
    notices.push(
      "Compensations are not shown: your role cannot open the Rewards and compensation history.",
    );
  }
  if (result.compensations_unavailable) {
    notices.push(
      "Compensations could not be read just now; they are not shown. Try again in a moment.",
    );
  }
  if (result.truncated) {
    notices.push(
      "Only the most recent linked records are shown. Open a record's screen for the full list.",
    );
  }

  return (
    <div className="space-y-6">
      {notices.length > 0 ? (
        <ul className="text-head-sm space-y-1 text-gray-600 dark:text-gray-400">
          {notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      ) : null}
      {result.chains.length === 0 ? (
        <div className="text-head-sm space-y-2 text-gray-600 dark:text-gray-400">
          <p>No linked records for &quot;{query}&quot;.</p>
          <p>{HOW_TO_SEARCH}</p>
        </div>
      ) : (
        result.chains.map((chain, index) => (
          <ChainBlock
            key={chain.member?._id ?? `chain-${index}`}
            chain={chain}
          />
        ))
      )}
    </div>
  );
}

function memberHeading(chain: UniversalSearchChain): string {
  if (chain.member) {
    return chain.member.username || chain.member.email || chain.member._id;
  }
  return chain.member_missing
    ? "Member record not found"
    : "Records with no linked member";
}

function formatDate(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
}

function ChainBlock({ chain }: { chain: UniversalSearchChain }) {
  const member = chain.member;
  return (
    <section className="space-y-3 border-t border-gray-200 pt-6 first:border-t-0 first:pt-0 dark:border-gray-800">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-head-md font-semibold text-gray-800 dark:text-white/90">
          {memberHeading(chain)}
        </h2>
        {chain.matched_by.length > 0 ? (
          <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Matched by{" "}
            {chain.matched_by.map((kind) => MATCH_LABEL[kind]).join(", ")}
          </span>
        ) : null}
      </div>
      {member ? (
        <p className="text-head-sm flex flex-wrap gap-x-2 text-gray-600 dark:text-gray-300">
          <Link
            href={memberSearchHref(member)}
            className="text-brand-700 dark:text-brand-400 hover:underline"
          >
            Open member
          </Link>
          {(
            [
              ["email", member.email],
              ["mobile", member.mobile],
              ["market", member.market],
            ] as const
          )
            .filter(([, value]) => Boolean(value))
            .map(([field, value]) => (
              <span key={field}>· {value}</span>
            ))}
        </p>
      ) : null}

      {chain.conversions.length > 0 ? (
        <HitList title="Partner records">
          {chain.conversions.map((c) => (
            <li key={c.conversion_id}>
              <Link
                href={conversionSearchHref(c)}
                className="text-brand-700 dark:text-brand-400 hover:underline"
              >
                {c.offer_name || "Partner record"} · {c.conversion_id}
              </Link>
              <Detail
                parts={[
                  c.order_number && `order ${c.order_number}`,
                  c.status,
                  formatDate(c.datetime_conversion),
                  c.tap_id && `tap ${c.tap_id}`,
                ]}
              />
            </li>
          ))}
        </HitList>
      ) : null}

      {chain.claims.length > 0 ? (
        <HitList title="Claims">
          {chain.claims.map((claim) => (
            <li key={claim._id}>
              <Link
                href={claimSearchHref(claim)}
                className="text-brand-700 dark:text-brand-400 hover:underline"
              >
                {claim.order_id ? `Order ${claim.order_id}` : claim._id}
              </Link>
              <Detail
                parts={[
                  claim.offer_name,
                  claim.status,
                  claim.partner_record_status &&
                    `partner record ${claim.partner_record_status}`,
                  formatDate(claim.created_at),
                ]}
              />
            </li>
          ))}
        </HitList>
      ) : null}

      {chain.taps.length > 0 ? (
        <HitList title="Taps">
          {chain.taps.map((tap) => (
            <li key={tap._id} className="text-gray-800 dark:text-gray-300">
              t_{tap._id}
              <Detail
                parts={[
                  tap.partner,
                  tap.flow,
                  tap.result,
                  tap.offer_id !== undefined && `offer ${tap.offer_id}`,
                  formatDate(tap.occurred_at),
                ]}
              />
            </li>
          ))}
        </HitList>
      ) : null}

      {chain.payouts.length > 0 ? (
        <HitList title="Payouts">
          {chain.payouts.map((payout) => (
            <li key={payout._id}>
              <Link
                href={payoutHref(payout)}
                className="text-brand-700 dark:text-brand-400 hover:underline"
              >
                {payout.amount_net ?? "—"} {payout.currency ?? ""}
              </Link>
              <Detail
                parts={[
                  withdrawStatusLabel(payout.status, payout.rejection_code),
                  formatDate(payout.created_at),
                ]}
              />
            </li>
          ))}
        </HitList>
      ) : null}

      {chain.compensations.length > 0 ? (
        <HitList title="Compensations">
          {chain.compensations.map((c) => (
            <li key={c._id}>
              {c.amount === undefined
                ? "Compensation"
                : `${c.amount} ${c.currency ?? ""}`.trim()}
              <Detail
                parts={[
                  c.order_number && `order ${c.order_number}`,
                  c.shop_name,
                  c.order_partner,
                  formatDate(c.created_at),
                ]}
              />
            </li>
          ))}
        </HitList>
      ) : null}
    </section>
  );
}

function Detail({
  parts,
}: {
  parts: Array<string | false | null | undefined>;
}) {
  const text = parts.filter(Boolean).join(" · ");
  return text ? (
    <span className="ml-2 text-gray-600 dark:text-gray-400">{text}</span>
  ) : null;
}

function HitList({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-head-sm-desc mb-1 font-semibold tracking-wider text-gray-600 uppercase dark:text-gray-400">
        {title}
      </h3>
      <ul className="text-head-sm list-inside list-disc space-y-1">
        {children}
      </ul>
    </div>
  );
}
