import {
  REFERRAL_DEVICE_LABELS,
  REFERRAL_STEP_LABELS,
} from "@/components/referral/referralFunnelLabels";
import type { ReferralFunnel } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";

/** The periods board 1A draws. 30D is picked on open, as on the classic page. */
export const FUNNEL_RANGES = ["7D", "30D", "90D"] as const;

export type FunnelRange = (typeof FUNNEL_RANGES)[number];

/** The API's word for each period (ReferralInsightsQueryDto, the dashboard's vocabulary). */
export const FUNNEL_RANGE_PARAM = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
} as const satisfies Record<FunnelRange, string>;

export type FunnelRangeParam = (typeof FUNNEL_RANGE_PARAM)[FunnelRange];

/**
 * The six steps board 1A draws as bars, in the API's order. consent_declined
 * is not one of them (decision 1: saying no to cookies is the friend's
 * choice, shown apart in grey, never a loss), and neither are the steps after
 * an account exists (phone verified, first activation, first approved
 * purchase), which the API also sends and this page does not draw.
 */
export const DRAWN_STEPS = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_accepted",
  "signup_started",
  "signup_completed",
] as const;

/**
 * The seven steps a friend reaches as a visitor, Said no included: the first
 * seven of the API's REFERRAL_VISIT_STEPS (apps/api/src/user/referral-visit.ts).
 * The three after them (phone verified, first activation, first approved
 * purchase) are written against the friend's account, often in a later period
 * than the visit, and this page does not draw them.
 */
const VISITOR_STEPS: readonly string[] = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_declined",
  "consent_accepted",
  "signup_started",
  "signup_completed",
];

export type FunnelBar = {
  step: (typeof DRAWN_STEPS)[number];
  label: string;
  reached: number;
  /** Of everyone who opened the link; null when nobody did (not measured, never 0%). */
  sharePercent: number | null;
  /** The bar's length, 0 to 100. */
  width: number;
  /** Lost since the bar above, in amber; null on the first bar. */
  lost: number | null;
  lostPercent: number | null;
  /** Accepted only: the friends who said no to cookies, apart and in grey. */
  saidNo: { count: number; percent: number | null } | null;
};

/** The API's rule (referral-funnel.ts percentOf): unknown out of nothing, else a whole percent. */
function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 100);
}

/**
 * Board 1A's bars from one funnel read. Each loss is measured from the drawn
 * bar above with the API's rules (floored at 0, a percent of the bar above).
 * The API measures Accepted against consent_declined, the step just above it
 * in the API's list, so for Accepted the page measures from "Saw the cookie
 * banner" and leaves out the friends who said no: they show apart.
 */
export function funnelBars(funnel: ReferralFunnel): FunnelBar[] {
  const reachedOf = (step: string) =>
    funnel.steps.find((row) => row.step === step)?.reached ?? 0;
  const opened = reachedOf("link_opened");
  const sawBanner = reachedOf("consent_shown");
  const saidNo = reachedOf("consent_declined");

  return DRAWN_STEPS.map((step, index): FunnelBar => {
    const reached = reachedOf(step);
    const bar = {
      step,
      label: REFERRAL_STEP_LABELS[step] ?? step,
      reached,
      sharePercent: percentOf(reached, opened),
      width:
        opened > 0 ? Math.min(100, Math.round((reached / opened) * 100)) : 0,
    };
    if (index === 0) {
      return { ...bar, lost: null, lostPercent: null, saidNo: null };
    }
    if (step === "consent_accepted") {
      const lost = Math.max(0, sawBanner - saidNo - reached);
      return {
        ...bar,
        lost,
        lostPercent: percentOf(lost, sawBanner),
        saidNo: { count: saidNo, percent: percentOf(saidNo, sawBanner) },
      };
    }
    const above = reachedOf(DRAWN_STEPS[index - 1]);
    const lost = Math.max(0, above - reached);
    return { ...bar, lost, lostPercent: percentOf(lost, above), saidNo: null };
  });
}

/**
 * Board 1C, "No visits in this period": every visitor step, device and dead
 * link of the period is 0. The steps after an account exists never end 1C: a
 * late purchase approval for a friend who visited earlier is not a visit, and
 * the page does not draw those steps. The records held are not a count of the
 * period (they run 90 days from each friend's last click), so they never
 * decide 1C either.
 */
export function isQuietPeriod(funnel: ReferralFunnel): boolean {
  return (
    funnel.steps
      .filter((row) => VISITOR_STEPS.includes(row.step))
      .every((row) => row.reached === 0) &&
    funnel.devices.every((row) => row.opened === 0 && row.joined === 0) &&
    funnel.deadLinks.length === 0
  );
}

const COUNT = new Intl.NumberFormat("en-US");

/** A count with thousands commas: 1,284. */
export function formatCount(value: number): string {
  return COUNT.format(value);
}

/** A whole percent as the API sends it, 15%; the placeholder when not measured, never 0%. */
export function formatPercent(value: number | null): string {
  return value === null ? EMPTY_VALUE : `${value}%`;
}

/** A device in the classic page's words (referralFunnelLabels.ts); an unknown key shows as sent. */
export function deviceLabel(device: string): string {
  return REFERRAL_DEVICE_LABELS[device] ?? device;
}

/** The What we keep line (boards 1A and 1C): records held, the next deletion and the 90-day rule. */
export function keepWords(holding: ReferralFunnel["holding"]): string {
  const records = holding.visitors === 1 ? "visitor record" : "visitor records";
  const next = holding.nextDeletion
    ? formatDateTimeLine(holding.nextDeletion)
    : EMPTY_VALUE;
  return `${formatCount(holding.visitors)} ${records} held. Next deletion ${next}. A record deletes 90 days after the friend's last click.`;
}
