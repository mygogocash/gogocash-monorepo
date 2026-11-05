import { normalizeUserEmails, normalizeUserMobiles } from "@/lib/userContact";
import {
  createContactRow,
  genderSelectStart,
  type WithdrawUserEditDraft,
} from "@/lib/withdrawUserContactState";

import type { MemberUser } from "./memberModel";

export type ProfileEditStart = {
  draft: WithdrawUserEditDraft;
  /** Emails on file, lower case: a changed row needs a code, these do not. */
  initialEmails: ReadonlySet<string>;
  initialMobiles: ReadonlySet<string>;
  /** The birth date as the board types it, dd/mm/yyyy. */
  birthText: string;
};

/**
 * A lossy copy of a stored birth date that is not yyyy-mm-dd: "12/05/1994"
 * reads as a December date, and one `Date` cannot read becomes empty. A save
 * therefore sends the birth date only when the admin changed it (#5361).
 */
function storedIsoDate(raw: string | undefined): string {
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function isoToBirthText(iso: string): string {
  const [year, month, day] = iso.split("-");
  return iso ? `${day}/${month}/${year}` : "";
}

/**
 * The edit board's starting state, the same draft the classic page's
 * "Edit user" builds, so saving sends exactly what it sends.
 */
export function profileEditStart(user: MemberUser): ProfileEditStart {
  const emails = normalizeUserEmails(user);
  const mobiles = normalizeUserMobiles(user);
  const birthdate = storedIsoDate(user.birthdate);
  return {
    draft: {
      emailRows: emails.length
        ? emails.map((value) => createContactRow(value))
        : [createContactRow("")],
      mobileRows: mobiles.length
        ? mobiles.map((value) => createContactRow(value))
        : [createContactRow("")],
      // The Username box (#5314): the API sends no full name.
      fullName: user.username ?? "",
      // #5361: "male" opens as Male; an unknown value as itself.
      gender: genderSelectStart(user.gender),
      birthdate,
    },
    initialEmails: new Set(emails.map((value) => value.toLowerCase())),
    initialMobiles: new Set(mobiles),
    birthText: isoToBirthText(birthdate),
  };
}

/**
 * dd/mm/yyyy to the stored `yyyy-mm-dd`. Empty clears the date; anything
 * else, or a day the calendar does not have, is `null`.
 */
export function birthTextToIso(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (!match) return null;
  const [, day, month, year] = match.map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}
