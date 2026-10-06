// Duplicate-key errors both backends throw, shaped like Mongoose E11000 so
// existing uniqueness maps (index name as a substring of message) still work.

export class DuplicateKeyError extends Error {
  readonly code = 11000;
  readonly index: string;
  constructor(index: string) {
    super(`E11000 duplicate key error index: ${index}`);
    this.name = "DuplicateKeyError";
    this.index = index;
  }
}

export function isDuplicateKey(
  error: unknown,
): error is DuplicateKeyError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === 11000
  );
}

export function isDraftUniquenessError(error: unknown): boolean {
  return (
    isDuplicateKey(error) &&
    String((error as { message?: string }).message ?? "").includes(
      "uniq_editable_legal_draft_per_slug",
    )
  );
}

/** Map a Postgres unique violation (23505) onto E11000 using the constraint. */
export function duplicateFromPg(error: unknown): DuplicateKeyError | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, message, constraint } = error as {
    code?: unknown;
    message?: unknown;
    constraint?: unknown;
  };
  if (code !== "23505") return null;
  const index = String(constraint ?? message ?? "unique");
  return new DuplicateKeyError(index);
}
