import { useEffect, useState } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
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
  copy: ReferralCopyOverridePayload;
}

interface ReferralProgrammeResponse {
  referral_bonus_percent?: unknown;
  copy?: unknown;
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
    return {
      percent,
      copy: { en: readSet(copy.en), th: readSet(copy.th) },
    };
  } catch {
    return undefined;
  }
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
