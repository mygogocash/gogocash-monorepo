"use client";

import FlashSaleItemLabel from "./FlashSaleItemLabel";
import {
  formatFlashSaleCountdown,
  formatMarketDateTime,
  wallClockToIsoInstant,
  type FlashSaleDraft,
  type FlashSaleMarketClock,
} from "./flashSaleEditorModel";
import { useNowMs } from "./useNowMs";

/** The app's copy when the campaign has no promise line (A3 `flashSaleCopy`). */
const FALLBACK_PROMISE = "Limited-time deals, today only";

type Props = {
  draft: FlashSaleDraft;
  clock: FlashSaleMarketClock;
};

/**
 * What a member will see: the Gojek-style bar pinned above the tab bar, then
 * the `/flash-sale` page hero and item order.
 *
 * Deliberately shows only what the admin controls. Item values, images and
 * any "claimed" bar come from the server at read time, after each item is
 * re-checked for eligibility, so the preview names the items and nothing else
 * rather than inventing a price or a count.
 */
export default function FlashSalePreview({ draft, clock }: Props) {
  const now = useNowMs(1_000);
  const startsAt = wallClockToIsoInstant(
    draft.startDate,
    draft.startTime,
    clock.offsetMinutes,
  );
  const endsAt = wallClockToIsoInstant(
    draft.endDate,
    draft.endTime,
    clock.offsetMinutes,
  );
  const startMs = startsAt ? Date.parse(startsAt) : null;
  const endMs = endsAt ? Date.parse(endsAt) : null;
  const promise = draft.subtitle.trim() || FALLBACK_PROMISE;
  const title = draft.title.trim() || "Untitled flash sale";

  let chip: string;
  if (startMs === null || endMs === null) {
    chip = "Set the window";
  } else if (now < startMs) {
    chip = `Starts ${formatMarketDateTime(startsAt as string, clock)}`;
  } else if (now < endMs) {
    chip = formatFlashSaleCountdown(endMs - now);
  } else {
    chip = "Ended";
  }

  return (
    <section
      aria-label="Member preview"
      className="rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]"
    >
      <h5 className="text-head-sm font-semibold text-gray-900 dark:text-white">
        Member preview
      </h5>
      <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
        The bar on v2 Home. Times follow {clock.label}. Values and images load
        from each item when members open the sale.
      </p>

      <div className="mt-3 flex items-center gap-3 rounded-t-2xl border border-gray-200 bg-gradient-to-r from-rose-50 to-amber-50 px-3 py-3 shadow-sm dark:border-gray-800 dark:from-rose-950/40 dark:to-amber-950/30">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white dark:bg-gray-900"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5 fill-rose-600">
            <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z" />
          </svg>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-head-md font-extrabold text-gray-900 dark:text-white">
              Flash Sale
            </span>
            <span className="text-head-sm-desc rounded-md bg-rose-600 px-2 py-0.5 font-semibold text-white tabular-nums">
              {chip}
            </span>
          </span>
          <span className="text-head-sm-desc mt-0.5 block truncate text-gray-800 dark:text-gray-300">
            {promise}
          </span>
        </span>
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-gray-900 dark:bg-gray-900 dark:text-white"
        >
          →
        </span>
      </div>

      <div className="mt-4 rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-head-sm font-semibold text-gray-900 dark:text-white">
          {title}
        </p>
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {promise}
        </p>
        {draft.items.length === 0 ? (
          <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
            No items yet.
          </p>
        ) : (
          <ol className="mt-2 grid grid-cols-2 gap-2">
            {draft.items.map((item) => (
              <li
                key={`${item.kind}:${item.refId}`}
                className="text-head-sm-desc truncate rounded-lg border border-gray-200 px-2 py-2 text-gray-800 dark:border-gray-800 dark:text-gray-300"
              >
                <FlashSaleItemLabel item={item} />
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
