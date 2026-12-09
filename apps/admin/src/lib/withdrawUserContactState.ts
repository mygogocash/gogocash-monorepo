import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

/** Max rows per contact type in the withdraw user editor (emails / phones). */
export const MAX_WITHDRAW_CONTACT_ROWS = 20;

export type UserContactRow = {
  clientId: string;
  value: string;
  /** False until OTP verified for values not already on file when edit started */
  otpVerified: boolean;
  otpInput: string;
  otpBusy: "idle" | "sending" | "verifying";
  contactMsg: string | null;
};

export type WithdrawUserEditDraft = {
  emailRows: UserContactRow[];
  mobileRows: UserContactRow[];
  /**
   * The Username box. The API takes it as `fullName` and stores it as the
   * member's username (#5314), so a save sends it through `usernameForSave`.
   */
  fullName: string;
  gender: string;
  birthdate: string;
};

export type WithdrawUserContactSavePlan = {
  /**
   * Omitted when this channel contains an unverified change. An empty array is
   * intentionally different: it means the admin verified clearing the channel.
   */
  emails?: string[];
  mobiles?: string[];
  deferredChannels: Array<"email" | "mobile">;
};

export function createContactRow(value: string): UserContactRow {
  return {
    clientId:
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `c-${Date.now()}-${cryptoRandomBase36(9)}`,
    value,
    otpVerified: true,
    otpInput: "",
    otpBusy: "idle",
    contactMsg: null,
  };
}

export function ensureUserContactRows(rows: unknown): UserContactRow[] {
  if (
    Array.isArray(rows) &&
    rows.length > 0 &&
    typeof rows[0] === "object" &&
    rows[0] !== null &&
    "clientId" in (rows[0] as object)
  ) {
    return rows as UserContactRow[];
  }
  return [createContactRow("")];
}

export function mergeContactValue(
  row: UserContactRow,
  newValue: string,
  initialSet: ReadonlySet<string>,
  kind: "email" | "mobile",
): UserContactRow {
  const v = newValue.trim();
  if (!v) {
    return {
      ...row,
      value: newValue,
      otpVerified: true,
      otpInput: "",
      otpBusy: "idle",
      contactMsg: null,
    };
  }
  const key = kind === "email" ? v.toLowerCase() : v;
  const onFile = initialSet.has(key);
  return {
    ...row,
    value: newValue,
    otpVerified: onFile,
    otpInput: onFile ? row.otpInput : "",
    otpBusy: "idle",
    contactMsg: onFile ? row.contactMsg : null,
  };
}

export function rowNeedsOtp(
  row: UserContactRow,
  initialSet: ReadonlySet<string>,
  kind: "email" | "mobile",
): boolean {
  const v = row.value.trim();
  if (!v) return false;
  const key = kind === "email" ? v.toLowerCase() : v;
  if (initialSet.has(key)) return false;
  return !row.otpVerified;
}

/**
 * Whether a contact row should display a "Verified" mark.
 *
 * - An **on-file** value (present when editing started) is verified when its
 *   channel was already verified on the user record (`initialChannelVerified`).
 * - A **newly added** value is verified once it has passed OTP this session
 *   (`row.otpVerified`).
 */
export function contactRowVerified(
  row: UserContactRow,
  initialSet: ReadonlySet<string>,
  kind: "email" | "mobile",
  initialChannelVerified: boolean,
): boolean {
  const v = row.value.trim();
  if (!v) return false;
  const key = kind === "email" ? v.toLowerCase() : v;
  if (initialSet.has(key)) return initialChannelVerified;
  return row.otpVerified;
}

export function allContactsVerifiedForSave(
  rows: UserContactRow[],
  initialSet: ReadonlySet<string>,
  kind: "email" | "mobile",
): boolean {
  return rows.every((row) => {
    const v = row.value.trim();
    if (!v) return true;
    return !rowNeedsOtp(row, initialSet, kind);
  });
}

export function buildWithdrawUserContactSavePlan(
  draft: WithdrawUserEditDraft,
  initialEmails: ReadonlySet<string>,
  initialMobiles: ReadonlySet<string>,
): WithdrawUserContactSavePlan {
  const emailRows = ensureUserContactRows(draft.emailRows);
  const mobileRows = ensureUserContactRows(draft.mobileRows);
  const emailsReady = allContactsVerifiedForSave(
    emailRows,
    initialEmails,
    "email",
  );
  const mobilesReady = allContactsVerifiedForSave(
    mobileRows,
    initialMobiles,
    "mobile",
  );
  const deferredChannels: Array<"email" | "mobile"> = [];

  if (!emailsReady) deferredChannels.push("email");
  if (!mobilesReady) deferredChannels.push("mobile");

  return {
    ...(emailsReady
      ? {
          emails: emailRows.map((row) => row.value.trim()).filter(Boolean),
        }
      : {}),
    ...(mobilesReady
      ? {
          mobiles: mobileRows.map((row) => row.value.trim()).filter(Boolean),
        }
      : {}),
    deferredChannels,
  };
}

/**
 * #5314: the username a profile save sends, as `fullName` (the API stores that
 * field as the member's username). Undefined, so the save leaves the username
 * as it is, while the box holds the starting username or is blank: a save that
 * only changes other fields, or an emptied box, never erases it.
 */
export function usernameForSave(
  startUsername: string,
  typed: string,
): string | undefined {
  const next = typed.trim();
  return next && next !== startUsername.trim() ? next : undefined;
}

/**
 * #5361: the gender or birth date a profile save sends. Undefined, so the save
 * leaves the stored value as it is, while the field still holds the value the
 * editor opened with. The editor's copy of a stored birth date is lossy (a
 * stored "12/05/1994" opens as a December date, one it cannot read opens
 * empty), so sending it back unchanged rewrote the member's data. An emptied
 * field is a change and is sent: it clears the value, as the admin asked.
 */
export function profileFieldForSave(
  start: string,
  current: string,
): string | undefined {
  return current !== start ? current : undefined;
}

/** The genders the admin profile forms offer. */
const PROFILE_GENDERS = [
  "Male",
  "Female",
  "LGBTQIA+",
  "Prefer not to say",
] as const;

/**
 * #5361: the gender select's starting value. The customer app stores gender
 * in lower case ("male", "female", "unspecified"), which matched no option, so
 * the select showed "Select gender" and going back to it cleared the member's
 * gender. A stored value an option spells, ignoring case, opens as that
 * option; any other opens as itself, offered as "Current: <value>"
 * (`genderSelectOptions`). A save sends the gender only when it differs from
 * this value (`profileFieldForSave`), so neither is ever written back unasked.
 */
export function genderSelectStart(stored: string | null | undefined): string {
  const value = (stored ?? "").trim();
  return (
    PROFILE_GENDERS.find(
      (option) => option.toLowerCase() === value.toLowerCase(),
    ) ?? value
  );
}

/** #5361: the gender options, after "Select gender", for `genderSelectStart`. */
export function genderSelectOptions(
  start: string,
): { value: string; label: string }[] {
  const options = PROFILE_GENDERS.map((gender) => ({
    value: gender,
    label: gender,
  }));
  return start && !options.some((option) => option.value === start)
    ? [{ value: start, label: `Current: ${start}` }, ...options]
    : options;
}

export function emptyWithdrawUserEditDraft(): WithdrawUserEditDraft {
  return {
    emailRows: [createContactRow("")],
    mobileRows: [createContactRow("")],
    fullName: "",
    gender: "",
    birthdate: "",
  };
}
