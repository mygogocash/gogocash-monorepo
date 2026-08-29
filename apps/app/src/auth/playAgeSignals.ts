import { Platform } from "react-native";

import {
  resolvePlayAgeAdmission,
  toPlayAgeRangeBounds,
  type PlayAgeAdmission,
  type PlayAgeRangeBounds,
  type PlayAgeSignalsStatus,
} from "./playAgeAdmission";

export {
  PLAY_ADULT_AGE,
  PLAY_AGE_MINOR_REFUSED_COPY,
  PLAY_AGE_VERIFICATION_REQUIRED_COPY,
  PLAY_AGE_VERIFICATION_STORE_URL,
  playAgeAdmissionTelemetry,
  presentPlayAgeAdmission,
  resolvePlayAgeAdmission,
  toPlayAgeRangeBounds,
} from "./playAgeAdmission";
export type {
  PlayAgeAdmission,
  PlayAgeAdmissionPresentation,
  PlayAgeRangeBounds,
  PlayAgeSignalsStatus,
} from "./playAgeAdmission";

export type PlayAgeSignalsPort = {
  platform: string;
  requestAccess: () => Promise<PlayAgeSignalsStatus>;
  requestRange: () => Promise<PlayAgeRangeBounds>;
};

async function defaultRequestAccess(): Promise<PlayAgeSignalsStatus> {
  const AgeRange = await import("expo-age-range");
  return AgeRange.requestAgeSignalsAccessAsync();
}

async function defaultRequestRange(): Promise<PlayAgeRangeBounds> {
  const AgeRange = await import("expo-age-range");
  const range = await AgeRange.requestAgeRangeAsync({ threshold1: 18 });
  return toPlayAgeRangeBounds(range);
}

/**
 * Android Play Age Signals check for create-account.
 * iOS/web and missing natives skip to the existing 20+ attestation.
 */
export async function checkPlayAgeAdmission(
  port?: Partial<PlayAgeSignalsPort>,
): Promise<PlayAgeAdmission> {
  const platform = port?.platform ?? Platform.OS;
  if (platform !== "android") {
    return { action: "skip" };
  }

  const requestAccess = port?.requestAccess ?? defaultRequestAccess;
  const requestRange = port?.requestRange ?? defaultRequestRange;

  try {
    const status = await requestAccess();
    if (status === "VERIFICATION_REQUIRED") {
      return resolvePlayAgeAdmission({ range: null, status });
    }
    if (status !== "SHARED") {
      return resolvePlayAgeAdmission({ range: null, status });
    }
    const range = await requestRange();
    return resolvePlayAgeAdmission({ range, status: "SHARED" });
  } catch {
    return { action: "skip" };
  }
}
