"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  universalSearch,
  type UniversalSearchChain,
  type UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import {
  claimSearchHref,
  conversionSearchHref,
} from "@/lib/globalDashboardSearch";

type Props = {
  query: string;
};

/**
 * #3132 — read-only linked chain for one search query. Minimal list layout;
 * final UX still follows the owner's screen design.
 */
export default function UniversalSearchResults({ query }: Props) {
  const trimmed = query.trim();
  if (!trimmed) {
    return (
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        Type an order number, partner record id, claim id, or member in the
        header search.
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
        const data = await universalSearch(query, { limit: 12 });
        if (!cancelled) setResult(data);
      } catch (err: unknown) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Search failed. Try again.",
          );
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
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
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

  if (!result || result.chains.length === 0) {
    return (
      <p className="text-head-sm text-gray-600 dark:text-gray-400">
        No linked results for &quot;{query}&quot;.
      </p>
    );
  }

  return (
    <div className="space-y-8">
      {result.chains.map((chain, index) => (
        <ChainBlock key={chainKey(chain, index)} chain={chain} />
      ))}
    </div>
  );
}

function chainKey(chain: UniversalSearchChain, index: number): string {
  return (
    chain.member?._id ||
    chain.conversions[0]?.conversion_id?.toString() ||
    chain.claims[0]?._id ||
    `chain-${index}`
  );
}

function ChainBlock({ chain }: { chain: UniversalSearchChain }) {
  return (
    <section className="space-y-3 border-t border-gray-200 pt-6 first:border-t-0 first:pt-0 dark:border-gray-800">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-head-md font-semibold text-gray-800 dark:text-white/90">
          {chain.member
            ? chain.member.username || chain.member.email || chain.member._id
            : "Unlinked records"}
        </h2>
        {chain.matched_by.length > 0 ? (
          <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            matched via {chain.matched_by.join(", ")}
          </span>
        ) : null}
      </div>
      {chain.member ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-300">
          Member{" "}
          <Link
            href={`/users?highlight=${encodeURIComponent(chain.member._id)}`}
            className="text-brand-700 dark:text-brand-400 hover:underline"
          >
            {chain.member.email || chain.member._id}
          </Link>
        </p>
      ) : null}

      {chain.conversions.length > 0 ? (
        <HitList title="Partner records / orders">
          {chain.conversions.map((c) => (
            <li key={String(c.conversion_id)}>
              <Link
                href={conversionSearchHref(c)}
                className="text-brand-700 dark:text-brand-400 hover:underline"
              >
                {c.offer_name || "Conversion"} · {c.conversion_id}
              </Link>
              <span className="ml-2 text-gray-600 dark:text-gray-400">
                {[c.adv_sub1, c.provider_conversion_id, c.conversion_status]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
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
                {claim.order_id || claim._id}
              </Link>
              <span className="ml-2 text-gray-600 dark:text-gray-400">
                {[claim.offer_name, claim.status].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </HitList>
      ) : null}

      {chain.taps.length > 0 ? (
        <HitList title="Taps">
          {chain.taps.map((tap) => (
            <li key={tap._id} className="text-gray-800 dark:text-gray-300">
              {tap.tap_id || tap._id}
              <span className="ml-2 text-gray-600 dark:text-gray-400">
                {[
                  tap.partner,
                  tap.result,
                  tap.offer_id && `offer ${tap.offer_id}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </HitList>
      ) : null}

      {chain.withdraws.length > 0 ? (
        <HitList title="Payouts">
          {chain.withdraws.map((w) => (
            <li key={w._id}>
              <Link
                href={`/withdraw/${w._id}`}
                className="text-brand-700 dark:text-brand-400 hover:underline"
              >
                {w.amount_net ?? "—"} {w.currency || "THB"}
              </Link>
              <span className="ml-2 text-gray-600 dark:text-gray-400">
                {w.status}
              </span>
            </li>
          ))}
        </HitList>
      ) : null}
    </section>
  );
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
