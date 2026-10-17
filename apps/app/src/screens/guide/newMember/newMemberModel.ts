/** The same floor as Personal Information (profileSaveValidation). */
export const MIN_USERNAME_LENGTH = 3;

/** The name is optional; once typed it needs at least 3 letters. */
export function usernameProblem(typed: string): "tooShort" | null {
  const name = typed.trim();
  return name.length > 0 && name.length < MIN_USERNAME_LENGTH
    ? "tooShort"
    : null;
}

/** What to save on leaving the field: the trimmed name, or null when there is nothing new to save. */
export function usernameToSave(typed: string, saved: string): string | null {
  const name = typed.trim();
  if (!name || usernameProblem(name) || name === saved.trim()) {
    return null;
  }
  return name;
}

/** The add-payout page opened from the new-member page offers "Go to Home" once. */
export const NEW_MEMBER_SOURCE = "new-member";
export const NEW_MEMBER_PAYOUT_HREF = `/method/create?from=${NEW_MEMBER_SOURCE}`;
