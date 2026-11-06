"use client";

import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  OFFER_TERMS_UNRECORDED_CURRENCY_NOTE,
  offerTermsHistoryQueryKey,
  offerTermsSavedBy,
  offerTermsShowsUnrecordedCurrency,
  offerTermsVersionsShown,
} from "@/lib/offerTermsHistory";

import { formatDateTimeLine } from "../../format";
import { ErrorLine, SectionHead } from "../parts";

/**
 * #3106: the program's cashback terms history. The changes to its Max cap or
 * member rate saved since recording began (#4515), newest first: when each
 * took effect, before → after, and who saved it. A save that changed nothing
 * the card shows is left out. Read only (`GET /admin/offer/:id/terms-history`).
 */
export default function CashbackTermsHistory({
  offerId,
  maxCap,
  memberRate,
}: {
  offerId: string;
  maxCap: number | null | undefined;
  memberRate: number | null | undefined;
}) {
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
  // #5438: each version carries its caps' currency from the server.
  const shown = offerTermsVersionsShown(versions);
  const headingId = `terms-history-${offerId}`;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHead
        id={headingId}
        title="Cashback terms history"
        chip="Newest first"
        description="Changes to the Max cap or the member rate saved since recording began, with when each took effect and who saved it."
      />
      {history.isError ? (
        <ErrorLine>
          {getApiErrorMessage(
            history.error,
            "The terms history could not be loaded.",
          )}
        </ErrorLine>
      ) : history.isPending ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Loading the terms history…
        </p>
      ) : shown.length === 0 ? (
        <>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No Max cap or member rate change is recorded yet.
          </p>
          <p className="text-ggc-caption text-ggc-ink-faint m-0">
            Changes saved before recording began were not recorded.
          </p>
        </>
      ) : (
        <>
          <ol className="rounded-ggc-xl border-ggc-line m-0 flex list-none flex-col border px-4 pt-4">
            {shown.map(({ version, lines }, index) => {
              const last = index === shown.length - 1;
              return (
                <li
                  key={version.id}
                  className="grid grid-cols-[128px_12px_minmax(0,1fr)] gap-x-3.5"
                >
                  <span className="text-ggc-caption text-ggc-ink-faint leading-5 whitespace-nowrap tabular-nums">
                    {formatDateTimeLine(version.effective_from)}
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex flex-col items-center self-stretch"
                  >
                    <span className="rounded-ggc-pill bg-ggc-accent mt-[5px] h-2.5 w-2.5 shrink-0" />
                    {last ? null : (
                      <span className="bg-ggc-line mt-1 w-px flex-auto" />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-col pb-4">
                    {lines.map((line) => (
                      <span
                        key={line}
                        className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]"
                      >
                        {line}
                      </span>
                    ))}
                    <span className="text-ggc-caption text-ggc-ink-faint">
                      {offerTermsSavedBy(version)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
          {offerTermsShowsUnrecordedCurrency(shown) ? (
            <p className="text-ggc-caption text-ggc-ink-faint m-0">
              {OFFER_TERMS_UNRECORDED_CURRENCY_NOTE}
            </p>
          ) : null}
        </>
      )}
      {total > shown.length ? (
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          {`Showing the newest ${shown.length} of ${total} changes.`}
        </p>
      ) : null}
    </section>
  );
}
