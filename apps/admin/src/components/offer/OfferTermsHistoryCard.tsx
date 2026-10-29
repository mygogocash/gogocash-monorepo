"use client";

import { useQuery } from "@tanstack/react-query";

import {
  CARD_CLASS,
  CardDescription,
  CardTitle,
} from "@/components/brand/brandPageUi";
import { apiClient } from "@/lib/api";
import { formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  offerTermsChangeLines,
  offerTermsHistoryQueryKey,
  offerTermsSavedBy,
} from "@/lib/offerTermsHistory";

type OfferTermsHistoryCardProps = {
  offerId: string;
  /** The Max cap's currency: `maxCapCurrency(offer.currency)`. */
  currency: string;
  maxCap: number | null | undefined;
  memberRate: number | null | undefined;
};

/**
 * #3106: the brand's cashback terms history on the classic brand page. Every
 * saved change to its Max cap or member rate, newest first: when it took
 * effect, the value before and after, and who saved it. Read only
 * (`GET /admin/offer/:id/terms-history`).
 */
export default function OfferTermsHistoryCard({
  offerId,
  currency,
  maxCap,
  memberRate,
}: OfferTermsHistoryCardProps) {
  const history = useQuery({
    queryKey: offerTermsHistoryQueryKey(offerId, maxCap, memberRate),
    queryFn: () => apiClient.getOfferTermsHistory(offerId),
    // Read again on every key switch. The app's client treats a query as fresh
    // for two minutes, so a term moved back to an earlier value would show the
    // list read before the latest save.
    staleTime: 0,
  });
  const versions = history.data?.data ?? [];
  const total = history.data?.total ?? 0;

  let body;
  if (history.isError) {
    body = (
      <p
        role="alert"
        className="text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
      >
        {getApiErrorMessage(
          history.error,
          "The terms history could not be loaded.",
        )}
      </p>
    );
  } else if (history.isPending) {
    body = (
      <p className="text-head-sm mt-4 text-gray-800 dark:text-gray-300">
        Loading the terms history…
      </p>
    );
  } else if (versions.length === 0) {
    body = (
      <p className="text-head-sm mt-4 text-gray-800 dark:text-gray-300">
        No Max cap or member rate change is recorded yet.
      </p>
    );
  } else {
    body = (
      <ol className="mt-4 flex flex-col gap-2.5">
        {versions.map((version) => (
          <li key={version.id}>
            <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
              {formatDateTime(version.effective_from, { seconds: false })}
            </p>
            {offerTermsChangeLines(version, currency).map((line) => (
              <p
                key={line}
                className="text-head-sm mt-0.5 text-gray-900 dark:text-white"
              >
                {line}
              </p>
            ))}
            <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
              {offerTermsSavedBy(version)}
            </p>
          </li>
        ))}
      </ol>
    );
  }

  return (
    <section className={CARD_CLASS} aria-label="Cashback terms history">
      <CardTitle>Cashback terms history</CardTitle>
      <CardDescription>
        Every saved change to this brand&apos;s Max cap or member rate, newest
        first, with when it took effect and who saved it.
      </CardDescription>
      {body}
      {total > versions.length ? (
        <p className="text-head-sm-desc mt-0.5 text-gray-600 dark:text-gray-400">
          {`Showing the newest ${versions.length} of ${total} changes.`}
        </p>
      ) : null}
    </section>
  );
}
