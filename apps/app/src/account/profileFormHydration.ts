import { normalizeStoredBirthdateToDmy } from "@mobile/account/ageVerification";
import type { ProfileFormValues, ProfileIdType } from "@mobile/account/profileUpdatePayload";
import {
  mobileSessionMatchesIdentity,
  type MobileSession,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import {
  isUserProfileResponse,
  type UserProfileResponse,
} from "@mobile/api/profileTypes";
import { webAuthPage } from "@mobile/design/webDesignParity";

export type ProfileResourceSnapshot = {
  readonly data: unknown;
  readonly requestIdentity?: MobileSessionIdentity;
  readonly status: string;
};

export type OwnedProfileFormValues = {
  readonly ownerIdentity: MobileSessionIdentity;
  readonly profile: UserProfileResponse;
  readonly values: ProfileFormValues;
};

export function emptyProfileFormValues(username = ""): ProfileFormValues {
  return {
    address: "",
    birthdate: "",
    city: "",
    country: "",
    idNumber: "",
    idType: "national",
    state: "",
    username,
    zip: "",
  };
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function resolveCountryLabel(storedCountry: string): string {
  if (!storedCountry) {
    return "";
  }
  const normalized = storedCountry.toLocaleLowerCase("en-US");
  return (
    webAuthPage.countries.find(
      ({ code, label }) =>
        code.toLocaleLowerCase("en-US") === normalized ||
        label.toLocaleLowerCase("en-US") === normalized,
    )?.label ?? storedCountry
  );
}

export function mapUserProfileToProfileFormValues(
  profile: UserProfileResponse,
  fallbackUsername = "",
): ProfileFormValues {
  const record = profile as unknown as Record<string, unknown>;
  const nationalId = readString(record, "id_card");
  const passport = readString(record, "passport");
  const idType: ProfileIdType = nationalId ? "national" : "passport";
  const storedBirthdate = readString(record, "birthdate");

  return {
    address: readString(record, "legal_address"),
    birthdate: storedBirthdate
      ? normalizeStoredBirthdateToDmy(storedBirthdate)
      : "",
    city: readString(record, "city"),
    country: resolveCountryLabel(readString(record, "country")),
    idNumber: nationalId || passport,
    idType: nationalId || passport ? idType : "national",
    state: readString(record, "state"),
    username: readString(record, "username") || fallbackUsername,
    zip: readString(record, "zip"),
  };
}

/**
 * Narrow a profile query to data owned by the session currently on screen.
 * Both the query's captured request identity and the response `_id` must match;
 * stale account-A data is ignored synchronously while account B is rendering.
 */
export function resolveOwnedProfileFormValues(
  resource: ProfileResourceSnapshot | null | undefined,
  session: MobileSession,
  fallbackUsername = "",
): OwnedProfileFormValues | null {
  if (
    resource?.status !== "ready" ||
    !resource.requestIdentity ||
    !mobileSessionMatchesIdentity(session, resource.requestIdentity) ||
    !isUserProfileResponse(resource.data)
  ) {
    return null;
  }

  const responseId = resource.data._id.trim();
  const expectedId = resource.requestIdentity.accountId?.trim();
  if (!responseId || (expectedId && responseId !== expectedId)) {
    return null;
  }

  return {
    ownerIdentity: resource.requestIdentity,
    profile: resource.data,
    values: mapUserProfileToProfileFormValues(
      resource.data,
      fallbackUsername,
    ),
  };
}
