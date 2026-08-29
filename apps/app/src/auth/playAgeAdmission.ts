/**
 * Play Age Signals admission for GoGoCash Android create-account.
 *
 * Brazil Digital ECA / Texas SB2420 (Play help 6223646): when Play shares a
 * band that is under 18, refuse account create. The Thai 20+ checkbox stays
 * the legal-capacity attestation. Age Signals is never used for ads,
 * profiling, or analytics — do not send bounds to PostHog or the API.
 */

export const PLAY_ADULT_AGE = 18;

export const PLAY_AGE_VERIFICATION_STORE_URL =
  "https://play.google.com/store/account";

export const PLAY_AGE_MINOR_REFUSED_COPY =
  "GoGoCash is for adults 18 and over. You cannot create an account.";

export const PLAY_AGE_VERIFICATION_REQUIRED_COPY =
  "Finish age verification in the Google Play Store, then try again.";

export type PlayAgeSignalsStatus =
  | "SHARED"
  | "NOT_SHARED"
  | "VERIFICATION_REQUIRED"
  | null;

export type PlayAgeRangeBounds = {
  lowerBound: number | null;
  upperBound: number | null;
};

export type PlayAgeAdmission =
  | { action: "allow" }
  | { action: "skip" }
  | { action: "refuse_minor" }
  | { action: "verification_required" };

export type PlayAgeAdmissionPresentation = {
  blocked: boolean;
  copy: string | null;
  playStoreUrl: string | null;
};

export function toPlayAgeRangeBounds(range: {
  lowerBound?: number | null;
  upperBound?: number | null;
  [key: string]: unknown;
}): PlayAgeRangeBounds {
  return {
    lowerBound: range.lowerBound ?? null,
    upperBound: range.upperBound ?? null,
  };
}

function isPlayAgeBandUnder18(
  lowerBound: number | null,
  upperBound: number | null,
): boolean {
  if (typeof upperBound === "number" && upperBound < PLAY_ADULT_AGE) {
    return true;
  }
  if (typeof lowerBound === "number" && lowerBound < PLAY_ADULT_AGE) {
    return true;
  }
  return false;
}

export function resolvePlayAgeAdmission(input: {
  range: PlayAgeRangeBounds | null;
  status: PlayAgeSignalsStatus;
}): PlayAgeAdmission {
  if (input.status === "VERIFICATION_REQUIRED") {
    return { action: "verification_required" };
  }
  if (input.status !== "SHARED") {
    return { action: "skip" };
  }

  const lowerBound = input.range?.lowerBound ?? null;
  const upperBound = input.range?.upperBound ?? null;
  if (isPlayAgeBandUnder18(lowerBound, upperBound)) {
    return { action: "refuse_minor" };
  }
  if (typeof lowerBound === "number" && lowerBound >= PLAY_ADULT_AGE) {
    return { action: "allow" };
  }
  return { action: "skip" };
}

export function presentPlayAgeAdmission(
  admission: PlayAgeAdmission,
): PlayAgeAdmissionPresentation {
  if (admission.action === "refuse_minor") {
    return {
      blocked: true,
      copy: PLAY_AGE_MINOR_REFUSED_COPY,
      playStoreUrl: null,
    };
  }
  if (admission.action === "verification_required") {
    return {
      blocked: true,
      copy: PLAY_AGE_VERIFICATION_REQUIRED_COPY,
      playStoreUrl: PLAY_AGE_VERIFICATION_STORE_URL,
    };
  }
  return { blocked: false, copy: null, playStoreUrl: null };
}

/** Analytics-safe: action only. Never include bounds or Play metadata. */
export function playAgeAdmissionTelemetry(
  admission: PlayAgeAdmission,
): { play_age_admission: PlayAgeAdmission["action"] } {
  return { play_age_admission: admission.action };
}
