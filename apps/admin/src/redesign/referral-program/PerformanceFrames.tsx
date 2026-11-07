"use client";

import { useRef, useState } from "react";

import RangeToggle, { FILED_RANGES, type FiledRange } from "../ui/RangeToggle";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import {
  bonusPaidNotes,
  frameTotals,
  rangeParam,
  serverWords,
} from "./referralProgramModel";
import { RefusalWords, useTryAgainFocus } from "./tryAgainFocus";
import { useReferralInsights } from "./useReferralProgramData";

const FRAMES_LINE =
  "Inviters and friends count by the day the friend joined. Bonus paid counts by the day each bonus was paid. Thailand only.";

/** Board 1A's four frames and their time range (GET /admin/referral-insights). */
export default function PerformanceFrames() {
  const [range, setRange] = useState<FiledRange>("30D");
  const insightsQ = useReferralInsights(rangeParam(range));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const refusalRef = useRef<HTMLParagraphElement>(null);
  // Try again sends focus to the refusal words or the Performance heading,
  // never the page body (#5281 L3).
  const pressedTryAgain = useTryAgainFocus(insightsQ.isFetching);

  let body;
  if (insightsQ.isError) {
    body = isRefusal(insightsQ.error) ? (
      <RefusalWords ref={refusalRef} error={insightsQ.error} />
    ) : (
      <StateBlock
        variant="error"
        what="the referral figures"
        reason={serverWords(insightsQ.error)}
        onRetry={() => {
          pressedTryAgain({
            home: () => headingRef.current,
            words: () => refusalRef.current,
          });
          void insightsQ.refetch();
        }}
      />
    );
  } else if (!insightsQ.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="frames"
        count={4}
        label="Loading the referral figures"
      />
    );
  } else {
    const notes = bonusPaidNotes(insightsQ.data);
    body = (
      <SummaryFrames
        totals={frameTotals(
          insightsQ.data,
          notes.length > 0 ? (
            <span className="flex flex-col gap-0.5">
              {notes.map((note) => (
                <span key={note}>{note}</span>
              ))}
            </span>
          ) : undefined,
        )}
      />
    );
  }

  return (
    <section
      aria-labelledby="referral-performance-heading"
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          ref={headingRef}
          id="referral-performance-heading"
          tabIndex={-1}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Performance
        </h2>
        <div className="ml-auto">
          <RangeToggle
            options={FILED_RANGES}
            value={range}
            onChange={setRange}
            label="Time range for the figures"
          />
        </div>
      </div>
      <p className="text-ggc-body text-ggc-ink-muted m-0">{FRAMES_LINE}</p>
      {body}
    </section>
  );
}
