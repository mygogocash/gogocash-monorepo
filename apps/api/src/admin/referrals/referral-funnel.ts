import { REFERRAL_VISIT_STEPS } from 'src/user/referral-visit';

/**
 * The invite funnel, shaped for the admin screen (B4).
 *
 * Kept pure and separate from the queries that feed it, because every rule
 * worth getting right here is a reading rule rather than a database one: what a
 * missing step means, what a loss means when a later step out-counts an earlier
 * one, and when a percentage is genuinely unknown rather than zero. Those are
 * the answers an operator acts on, so they are the ones pinned by tests.
 *
 * `ReferralFunnelDay` stores REACHED-counts, not died-counts. The number who
 * died at a step is that step's count minus the next one's — computed here.
 * Storing died-counts instead would mean moving a visitor between buckets as
 * they progress, and a stored answer that has to be moved is one that will
 * eventually be wrong.
 */

export type ReferralFunnelTallyRow = {
  step: string;
  device: string;
  count: number;
};

export type ReferralFunnelDeadLinkRow = {
  referralCode: string;
  opened: number;
  shown: number;
};

export type ReferralFunnelHolding = {
  visitors: number;
  nextDeletion: Date | null;
};

export type ReferralFunnelStep = {
  step: string;
  reached: number;
  /** Null on the first step: nothing sits above it, so nobody was lost there. */
  lost: number | null;
  lostPercent: number | null;
};

export type ReferralFunnelDevice = {
  device: string;
  opened: number;
  joined: number;
  /** Null when nobody opened on it — a different fact from a rate of zero. */
  joinPercent: number | null;
};

export type ReferralFunnel = {
  range: string;
  steps: ReferralFunnelStep[];
  devices: ReferralFunnelDevice[];
  deadLinks: (ReferralFunnelDeadLinkRow & { deadPercent: number })[];
  holding: ReferralFunnelHolding;
};

const FIRST_STEP = REFERRAL_VISIT_STEPS[0];

/**
 * "Joined" means joined, and is pinned to the step rather than to the end of
 * the list.
 *
 * It used to read `REFERRAL_VISIT_STEPS[length - 1]`, which was the same thing
 * only for as long as signing up was the last thing we tracked. Extending the
 * vocabulary to the purchase the inviter is actually paid for would have
 * silently redefined every device's join rate as "bought something", collapsing
 * the numbers on this screen with no code change anywhere near it — a
 * regression that reads as a real-world crash rather than a definition moving
 * underfoot.
 */
const JOINED_STEP = 'signup_completed';

function percentOf(part: number, whole: number): number | null {
  // Unknown, not zero. A rate out of nothing is a question nobody measured, and
  // printing 0% would answer it with a claim the data does not support.
  if (whole <= 0) return null;
  return Math.round((part / whole) * 100);
}

/**
 * The share of a code's opens that showed nothing, as the page prints it, as a
 * MongoDB expression over `$opened` and `$shown`: `percentOf(opened - shown,
 * opened)` above, computed where the query sorts and limits, so the twenty
 * codes it keeps are the twenty this module would put first (#5233).
 *
 * `$round` would be shorter, but it rounds a half to the even number (12.5 is
 * 12) and `Math.round` rounds it up (13), so two codes the page prints as 13%
 * could be ordered differently by the query and by the page. `$floor` of the
 * value plus a half is `Math.round` for every positive value. Only codes with
 * opens reach it, so there is no division by zero. A real-MongoDB spec checks
 * every pair of opens up to 300 and shown against `percentOf`.
 */
export const DEAD_PERCENT_EXPRESSION = {
  $floor: {
    $add: [
      {
        $multiply: [
          { $divide: [{ $subtract: ['$opened', '$shown'] }, '$opened'] },
          100,
        ],
      },
      0.5,
    ],
  },
};

/**
 * Code-unit order, which is MongoDB's default string order, so the query's
 * tie-break on the code and this one agree. `localeCompare` ordered a mix of
 * upper and lower case differently, and the two could then disagree about which
 * of the tied codes make the cut.
 */
function compareCodes(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export function shapeReferralFunnel(input: {
  range: string;
  tally: readonly ReferralFunnelTallyRow[];
  deadLinks?: readonly ReferralFunnelDeadLinkRow[];
  holding?: ReferralFunnelHolding;
}): ReferralFunnel {
  const byStep = new Map<string, number>();
  const openedByDevice = new Map<string, number>();
  const joinedByDevice = new Map<string, number>();

  for (const row of input.tally ?? []) {
    const count = Number(row?.count ?? 0);
    if (!Number.isFinite(count) || count <= 0) continue;
    byStep.set(row.step, (byStep.get(row.step) ?? 0) + count);

    const device = row.device || 'unknown';
    if (row.step === FIRST_STEP) {
      openedByDevice.set(device, (openedByDevice.get(device) ?? 0) + count);
    } else if (row.step === JOINED_STEP) {
      joinedByDevice.set(device, (joinedByDevice.get(device) ?? 0) + count);
    }
  }

  /*
   * Every step, always, in vocabulary order. A step nobody reached is a real
   * answer — and the most important one on the chart — so leaving it out would
   * let a total collapse look like a step that was never built.
   */
  const steps: ReferralFunnelStep[] = REFERRAL_VISIT_STEPS.map(
    (step, index) => {
      const reached = byStep.get(step) ?? 0;
      if (index === 0) {
        return { lost: null, lostPercent: null, reached, step };
      }
      const above = byStep.get(REFERRAL_VISIT_STEPS[index - 1]) ?? 0;
      // Floored at zero: a later step can out-count an earlier one when a browser
      // reports out of order or a row lands late, and a negative loss is never a
      // real answer.
      const lost = Math.max(0, above - reached);
      return { lost, lostPercent: percentOf(lost, above), reached, step };
    },
  );

  const devices: ReferralFunnelDevice[] = [
    ...new Set([...openedByDevice.keys(), ...joinedByDevice.keys()]),
  ]
    .map((device) => {
      const opened = openedByDevice.get(device) ?? 0;
      const joined = joinedByDevice.get(device) ?? 0;
      return { device, joinPercent: percentOf(joined, opened), joined, opened };
    })
    .sort((a, b) => b.opened - a.opened || a.device.localeCompare(b.device));

  /*
   * Only codes actually losing people. A healthy code in this list would bury
   * the broken ones, which is the single thing this panel exists to surface.
   */
  const deadLinks = (input.deadLinks ?? [])
    .filter((row) => row.shown < row.opened)
    .map((row) => ({
      ...row,
      deadPercent: percentOf(row.opened - row.shown, row.opened) ?? 0,
    }))
    .sort(
      (a, b) =>
        b.deadPercent - a.deadPercent ||
        b.opened - a.opened ||
        compareCodes(a.referralCode, b.referralCode),
    );

  return {
    deadLinks,
    devices,
    holding: input.holding ?? { nextDeletion: null, visitors: 0 },
    range: input.range,
    steps,
  };
}

/**
 * The wire shape, snake_case like every other payload on this controller.
 *
 * The shaping above stays camelCase because it is domain logic and reads better
 * that way; the translation happens once, here, at the boundary. Two casings on
 * one controller is the kind of inconsistency that costs a reader five minutes
 * every time they touch it.
 */
export function serializeReferralFunnel(funnel: ReferralFunnel) {
  return {
    range: funnel.range,
    steps: funnel.steps.map((step) => ({
      step: step.step,
      reached: step.reached,
      lost: step.lost,
      lost_percent: step.lostPercent,
    })),
    devices: funnel.devices.map((device) => ({
      device: device.device,
      opened: device.opened,
      joined: device.joined,
      join_percent: device.joinPercent,
    })),
    dead_links: funnel.deadLinks.map((link) => ({
      referral_code: link.referralCode,
      opened: link.opened,
      shown: link.shown,
      dead_percent: link.deadPercent,
    })),
    holding: {
      visitors: funnel.holding.visitors,
      next_deletion: funnel.holding.nextDeletion,
    },
  };
}
