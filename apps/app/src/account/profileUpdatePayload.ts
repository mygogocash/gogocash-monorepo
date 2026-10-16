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
export type ProfileFormValues = {
  readonly address: string;
  readonly birthdate: string;
  readonly city: string;
  readonly country: string;
  readonly state: string;
  readonly username: string;
  readonly zip: string;
};

export type ProfileUpdatePayload = {
  birthdate?: string;
  city?: string;
  country?: string;
  /** Personal Information design H only ("male" / "female" / "unspecified"); the server keeps it as words. */
  gender?: string;
  legal_address?: string;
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

  // `id_card` / `passport` used to be written here. Collection of both was
  // withdrawn — nothing read them and holding a national ID with no purpose is a
  // data-minimisation problem. See the note in
  // `apps/api/src/user/schemas/user.schema.ts`.

  return payload;
}
