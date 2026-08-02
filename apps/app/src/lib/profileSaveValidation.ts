import { parseDmyDate } from "@mobile/lib/birthdate";

// Identity validators were too loose — passport was length-only (accepted "#@!ABC1" despite the
// "alphanumeric" copy), and birthdate was format-only (accepted "45-13-2026" and future dates).
// Exported as pure functions for unit testing (mirrors isOver20).
export function isValidPassportId(input: string): boolean {
  return /^[A-Za-z0-9]{7,15}$/.test(input.trim());
}

// Birthdate is entered as DD-MM-YYYY (Thai-locale format). parseDmyDate handles the strict format +
// calendar-roll-over rejection; here we only add the "not in the future" rule.
export function isValidBirthdate(input: string, now: Date = new Date()): boolean {
  const parsed = parseDmyDate(input);
  if (!parsed) {
    return false;
  }
  return parsed.getTime() <= now.getTime();
}

/** Snapshot of editable personal-info fields at edit-mode entry (#958). */
export type ProfileEditableFields = {
  username: string;
  idType: "national" | "passport";
  idNumber: string;
  address: string;
  zip: string;
  birthdate: string;
};

/**
 * #958 — one change = savable.
 * Validate dirty fields and any non-empty values that need format checks.
 * Empty untouched address / zip / birthdate / id do not block the save.
 */
export function collectProfileSaveErrors(
  current: ProfileEditableFields,
  baseline: ProfileEditableFields,
  now: Date = new Date(),
): string[] {
  const nextErrors: string[] = [];
  const dirty = (key: keyof ProfileEditableFields) =>
    current[key] !== baseline[key];
  const nonEmpty = (value: string) => value.trim().length > 0;

  if (dirty("username") || nonEmpty(current.username)) {
    if (!current.username.trim() || current.username.trim().length < 3) {
      nextErrors.push("Username must be at least 3 characters.");
    }
  }

  if (dirty("idNumber") || dirty("idType") || nonEmpty(current.idNumber)) {
    if (current.idType === "national") {
      const cleaned = current.idNumber.replace(/\D/g, "");
      if (cleaned.length !== 13) {
        nextErrors.push("National ID must be exactly 13 digits.");
      }
    } else if (!isValidPassportId(current.idNumber)) {
      nextErrors.push(
        "Passport must be between 7 and 15 alphanumeric characters.",
      );
    }
  }

  // Optional until provided: empty is fine; non-empty must meet format rules.
  if (nonEmpty(current.address) && current.address.trim().length < 10) {
    nextErrors.push("Address must be at least 10 characters.");
  }

  if (
    nonEmpty(current.zip) &&
    current.zip.replace(/\D/g, "").length !== 5
  ) {
    nextErrors.push("Zip Code must be exactly 5 digits.");
  }

  if (nonEmpty(current.birthdate) && !isValidBirthdate(current.birthdate, now)) {
    nextErrors.push("Birthdate must be in DD-MM-YYYY format.");
  }

  return nextErrors;
}
