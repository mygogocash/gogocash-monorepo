import { useEffect, useState } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
import { payablePercent } from "@mobile/referral/referralRewardCards";
import type {
  ReferralCopyOverridePayload,
  ReferralCopySlot,
  ReferralOverrideSet,
} from "@mobile/referral/referralRewardOverrides";

/**
 * The referral offer, read as one thing: the live percentage and whatever
 * sentences an operator has written for it.
 *
 * One request on purpose. The words and the number describe each other, and
 * two requests can land far enough apart to show a member a rate from one
 * moment beside wording from another.
 *
 * Nothing here throws. The card is fully drawable from copy that ships inside
 * the app, so a dead network costs a member the operator's wording — never the
 * card, and never the offer.
 */

export interface ReferralProgramme {
  percent: number;
  /**
   * How many of one friend's approved purchases pay the inviter, and the days a
   * newly referred friend gets to shop (#2598). Absent when the API did not
   * send a usable value; the card then keeps the numbers it ships with.
   */
  maxConversions?: number;
  windowDays?: number;
  /**
   * The admin "Referral bonus" switch (#3101): whether a friend who signs up
   * now earns their inviter the cash bonus. True only when the API sent the
   * literal `true`; an API older than the switch reads as off.
   */
  bonusEnabled: boolean;
  copy: ReferralCopyOverridePayload;
}

interface ReferralProgrammeResponse {
  referral_bonus_percent?: unknown;
  referral_bonus_enabled?: unknown;
  inviter_max_conversions?: unknown;
  friend_purchase_window_days?: unknown;
  copy?: unknown;
}

/** A whole number of 1 or more, the only shape the API accepts for both. */
function positiveWhole(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : undefined;
}

const SLOTS: readonly ReferralCopySlot[] = ["tag", "lead", "body", "fine"];

/** Only known slots, only real strings — the rest is dropped, never rendered. */
function readSet(raw: unknown): ReferralOverrideSet {
  const set: ReferralOverrideSet = {};
  if (typeof raw !== "object" || raw === null) return set;
  const source = raw as Record<string, unknown>;
  for (const slot of SLOTS) {
    const value = source[slot];
    if (typeof value === "string" && value.trim()) set[slot] = value.trim();
  }
  return set;
}

export async function getReferralProgramme(): Promise<
  ReferralProgramme | undefined
> {
  try {
    const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
    if (!client) return undefined;
    const res = await client.get<ReferralProgrammeResponse>(
      "/point/referral-programme",
    );
    const percent = res?.referral_bonus_percent;
    /*
     * The same payable range the card copy uses. A 0 would advertise a bonus
     * nobody earns and a figure over 100 is not a share of anything, so both
     * mean "the card keeps its own fixture percentage" rather than "print it".
     */
    if (
      typeof percent !== "number" ||
      !Number.isFinite(percent) ||
      percent <= 0 ||
      percent > 100
    ) {
      return undefined;
    }
    const copy = (res?.copy ?? {}) as { en?: unknown; th?: unknown };
    const maxConversions = positiveWhole(res?.inviter_max_conversions);
    const windowDays = positiveWhole(res?.friend_purchase_window_days);
    return {
      percent,
      ...(maxConversions === undefined ? {} : { maxConversions }),
      ...(windowDays === undefined ? {} : { windowDays }),
      // Only the literal true, the rule the API applies to the stored value.
      bonusEnabled: res?.referral_bonus_enabled === true,
      copy: { en: readSet(copy.en), th: readSet(copy.th) },
    };
  } catch {
    return undefined;
  }
}

/**
 * The cash-bonus percentage the app may promise right now, or null (#3101).
 *
 * Every surface that shows or implies the inviter's cash bonus reads it through
 * this one rule. A percentage is promised only while the admin switch is on and
 * the percentage is payable. Off, an answer without the switch, and no answer
 * yet (or a failed read) all promise nothing: the same rule the cash card
 * already applies to a missing percentage, because money that may not be paid
 * must never be promised. Quest points are not part of it.
 */
export function referralCashBonusPercent(
  programme: ReferralProgramme | undefined,
): number | null {
  return programme?.bonusEnabled === true ? payablePercent(programme.percent) : null;
}

/**
 * React wrapper. Starts undefined so the card renders its shipped copy first,
 * then overlays whatever the operator wrote once it arrives.
 */
export function useReferralProgramme(): ReferralProgramme | undefined {
  const [programme, setProgramme] = useState<ReferralProgramme | undefined>(
    undefined,
  );
  useEffect(() => {
    let cancelled = false;
    void getReferralProgramme().then((value) => {
      if (!cancelled && value !== undefined) setProgramme(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return programme;
}
