"use client";

import {
  REFERRAL_DEVICE_LABELS,
  REFERRAL_STEP_LABELS,
} from "@/components/referral/referralFunnelLabels";
import type { ReferralJourney } from "@/types/adminModules";

/**
 * How one invited friend got here (A2).
 *
 * The receipt beside it answers what this friend earned. This answers how they
 * arrived: which invite they came through, on what, what they agreed to, and
 * every step in order with the moment it happened.
 *
 * EVERY STEP IS ALWAYS LISTED, reached or not. A list of only what happened
 * would make "they never saw the banner" look identical to "we never recorded
 * it", which is the one distinction this panel exists to make.
 *
 * A TIME IS EITHER REAL OR A DASH. The timed trail needs the friend's own
 * agreement, so a step can be known to have happened with no time attached.
 * That is an ordinary state, not a fault, and the panel says so in words rather
 * than filling the gap with the nearest date to hand.
 *
 * Only a friend who created an account reaches this panel. A visitor who never
 * signed up has no member page; they are counted on the funnel screen and never
 * listed one by one.
 */

function timeOf(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-GB", {
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    year: "numeric",
  });
}

const LINK_SHAPE_LABELS: Record<string, string> = {
  liff_state: "LINE link",
  ref: "Short link",
  referral_id: "Full link",
};

function JourneyCard({ journey }: { journey: ReferralJourney }) {
  return (
    <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-head-sm font-semibold text-gray-900 dark:text-white">
          {journey.referralCode || "—"}
        </span>
        <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {REFERRAL_DEVICE_LABELS[journey.device] ?? journey.device}
        </span>
        {journey.linkShape ? (
          <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {LINK_SHAPE_LABELS[journey.linkShape] ?? journey.linkShape}
          </span>
        ) : null}
      </div>

      {journey.consentGranted ? null : (
        <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
          This friend did not agree to be followed through the flow, so the
          steps below are known but untimed.
        </p>
      )}

      <ol className="mt-4 space-y-0">
        {journey.steps.map((step, index) => (
          <li className="flex gap-3" key={step.step}>
            {/* The rail: a filled dot for a step reached, a hollow one for a
                step that never happened, and a line joining them so the order
                reads as a path rather than a list of unrelated rows. */}
            <div className="flex flex-col items-center">
              <span
                className={
                  step.reached
                    ? "bg-brand-500 mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                    : "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full border border-gray-300 dark:border-gray-600"
                }
              />
              {index < journey.steps.length - 1 ? (
                <span className="w-px grow bg-gray-200 dark:bg-white/[0.02]" />
              ) : null}
            </div>
            <div className="flex min-w-0 grow items-baseline justify-between gap-3 pb-4">
              <p
                className={
                  step.reached
                    ? "text-head-sm text-gray-900 dark:text-white"
                    : "text-head-sm text-gray-400 dark:text-gray-600"
                }
              >
                {REFERRAL_STEP_LABELS[step.step] ?? step.step}
              </p>
              <p className="text-head-sm-desc shrink-0 text-gray-600 tabular-nums dark:text-gray-400">
                {step.reached ? timeOf(step.reachedAt) : ""}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default function FriendJourneyPanel({
  journeys,
}: {
  journeys: ReferralJourney[];
}) {
  return (
    <div className="min-w-0">
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        How they got here
      </p>

      {journeys.length === 0 ? (
        /*
         * Tracking has an off switch and a ninety-day expiry, so an empty trail
         * is an ordinary state for a real member — never a missing person. The
         * wording has to say that, or an operator reads it as a fault.
         */
        <p className="text-head-sm-desc mt-3 rounded-xl border border-dashed border-gray-200 p-5 text-center text-gray-600 dark:border-gray-800 dark:text-gray-400">
          No invite trail was recorded for this friend. Recording may have been
          off when they joined, or their ninety days have already passed.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {journeys.map((journey, index) => (
            <JourneyCard
              journey={journey}
              key={`${journey.referralCode}-${journey.firstSeenAt ?? index}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
