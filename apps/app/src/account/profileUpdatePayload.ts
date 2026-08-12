import { dmyToIso } from "@mobile/lib/birthdate";

/**
 * Builds the body for `PUT /user/profile` from the Personal Information form.
 *
 * Diff-based on purpose. Only fields the member actually changed are included;
 * an empty payload means there is nothing to send. This also keeps a partial or
 * legacy profile response from blanking fields that were absent from the read.
 *
 * The backend allowlists exactly these keys in `SELF_EDITABLE_PROFILE_FIELDS`
 * (apps/api/src/user/user.service.ts); anything else is dropped server-side.
 */
export type ProfileIdType = "national" | "passport";

export type ProfileFormValues = {
  readonly address: string;
  readonly birthdate: string;
  readonly city: string;
  readonly country: string;
  readonly idNumber: string;
  readonly idType: ProfileIdType;
  readonly state: string;
  readonly username: string;
  readonly zip: string;
};

export type ProfileUpdatePayload = {
  birthdate?: string;
  city?: string;
  country?: string;
  id_card?: string;
  legal_address?: string;
  passport?: string;
  state?: string;
  username?: string;
  zip?: string;
};

const clean = (value: string): string => value.trim();
const digitsOnly = (value: string): string => value.replace(/\D/g, "");

export function buildProfileUpdatePayload(
  current: ProfileFormValues,
  baseline: ProfileFormValues,
): ProfileUpdatePayload {
  const payload: ProfileUpdatePayload = {};

  const put = <K extends keyof ProfileUpdatePayload>(
    key: K,
    next: string,
    previous: string,
  ) => {
    if (clean(next) !== clean(previous)) {
      payload[key] = clean(next) as ProfileUpdatePayload[K];
    }
  };

  put("username", current.username, baseline.username);
  // The form's single street-address input is the KYC one. `address` is a
  // separate legacy field and is deliberately not written here.
  put("legal_address", current.address, baseline.address);
  put("country", current.country, baseline.country);
  put("state", current.state, baseline.state);
  put("city", current.city, baseline.city);
  put("zip", digitsOnly(current.zip), digitsOnly(baseline.zip));
  put(
    "birthdate",
    clean(current.birthdate) ? dmyToIso(current.birthdate) : "",
    clean(baseline.birthdate) ? dmyToIso(baseline.birthdate) : "",
  );

  // One number, two possible homes. A type-only switch with a visible/hydrated
  // number is a real move and must clear the old field. An empty type-only
  // switch remains inert so a partial profile read cannot clear an unseen ID.
  const normalizeIdNumber = (value: string, idType: ProfileIdType): string =>
    idType === "national" ? digitsOnly(value) : clean(value);
  const currentIdNumber = normalizeIdNumber(current.idNumber, current.idType);
  const baselineIdNumber = normalizeIdNumber(
    baseline.idNumber,
    baseline.idType,
  );
  if (
    currentIdNumber !== baselineIdNumber ||
    (current.idType !== baseline.idType && Boolean(currentIdNumber))
  ) {
    payload.id_card = current.idType === "national" ? currentIdNumber : "";
    payload.passport = current.idType === "passport" ? currentIdNumber : "";
  }

  return payload;
}
