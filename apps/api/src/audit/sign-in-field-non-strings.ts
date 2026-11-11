import mongoose from 'mongoose';
/**
 * #4430: how many members hold, in a field the admin contact save compares, a
 * value that is neither a string nor null.
 *
 * That save (#4543) writes only while each field still holds the value it
 * read (`contactSaveFilter` in user-contact-otp.service.ts), and it reads the
 * member through the User schema, where all of these are String paths. A
 * stored number, boolean, date or ObjectId reads back as a string, and an
 * array or object cannot be read at all, so the stored value never equals
 * what the save compares: every admin contact save for that member answers
 * 409 MEMBER_CHANGED_DURING_SAVE. A stored null reads as null and still
 * matches, and a missing field is compared as missing.
 *
 * Read only. Per field it asks one count, then one count of members with any
 * such field, each bounded by `maxTimeMS`, plus one estimated document count.
 * It never reads a document, so the report carries counts only: no id, name
 * or value. A database without `users` is reported as not found, never as
 * zero, so a wrong database cannot pass as "none".
 */

/**
 * The fields the admin contact save compares, in its order
 * (`CONTACT_SAVE_READ_FIELDS`); a spec pins the two lists together.
 */
export const SIGN_IN_FIELDS = [
  'email',
  'mobile',
  'provider',
  'id_firebase',
  'id_google',
  'id_facebook',
  'id_password',
  'verified_phone_e164',
  'id_line',
  'id_telegram',
] as const;

const USERS = 'users';

/** The only database calls this count makes. Nothing here writes. */
export type SignInFieldCountDb = {
  listCollections(
    filter: Record<string, never>,
    options: { nameOnly: true },
  ): { toArray(): Promise<Array<{ name: string }>> };
  collection(name: string): {
    estimatedDocumentCount(): Promise<number>;
    countDocuments(
      filter: Record<string, unknown>,
      options: { maxTimeMS: number },
    ): Promise<number>;
  };
};

export type SignInFieldNonStringCount = {
  field: string;
  nonString: number | 'timeout';
};

export type SignInFieldCountReport =
  | { collection: string; found: false }
  | {
      collection: string;
      found: true;
      total: number;
      fields: SignInFieldNonStringCount[];
      /** Members with at least one listed field that is not a string. */
      membersWithAnyNonString: number | 'timeout';
      /** Counts that hit `maxTimeMS`; run again with a longer limit. */
      timeouts: number;
    };

export type SignInFieldCountOptions = {
  confirmTarget: string | null;
  maxTimeMS: number;
};

const DEFAULT_COUNT_MAX_TIME_MS = 60_000;
const MIN_MAX_TIME_MS = 1_000;
const MAX_MAX_TIME_MS = 3_600_000;

function isTimeLimit(error: unknown): boolean {
  const failure = error as { code?: unknown; codeName?: unknown };
  return failure?.code === 50 || failure?.codeName === 'MaxTimeMSExpired';
}

/**
 * The two ways a field holds a value the save cannot compare: present and
 * neither a string nor null, or an array of any kind. `$type` matches an
 * array when one element matches, so the first branch alone would pass an
 * array of strings; the second takes every array.
 */
function nonStringBranches(field: string): Array<Record<string, unknown>> {
  return [
    {
      [field]: mongoose.trusted({
        $exists: true,
        $not: { $type: ['string', 'null'] },
      }),
    },
    { [field]: mongoose.trusted({ $type: 'array' }) },
  ];
}

export async function countSignInFieldNonStrings(
  db: SignInFieldCountDb,
  options: { maxTimeMS: number },
): Promise<SignInFieldCountReport> {
  const names = (
    await db.listCollections({}, { nameOnly: true }).toArray()
  ).map((entry) => entry.name);
  if (!names.includes(USERS)) return { collection: USERS, found: false };

  const users = db.collection(USERS);
  const total = await users.estimatedDocumentCount();
  let timeouts = 0;
  const count = async (
    filter: Record<string, unknown>,
  ): Promise<number | 'timeout'> => {
    try {
      return await users.countDocuments(filter, {
        maxTimeMS: options.maxTimeMS,
      });
    } catch (error) {
      if (!isTimeLimit(error)) throw error;
      timeouts += 1;
      return 'timeout';
    }
  };

  const fields: SignInFieldNonStringCount[] = [];
  for (const field of SIGN_IN_FIELDS) {
    fields.push({
      field,
      nonString: await count({ $or: nonStringBranches(field) }),
    });
  }
  const membersWithAnyNonString = await count({
    $or: SIGN_IN_FIELDS.flatMap((field) => nonStringBranches(field)),
  });
  return {
    collection: USERS,
    found: true,
    total,
    fields,
    membersWithAnyNonString,
    timeouts,
  };
}

/**
 * Flags: `--confirm-target=<hosts>/<database>` (required by the script) and
 * `--max-time-ms=<1000..3600000>`. Anything else, `--apply` and `--dry-run`
 * included, is refused: this script never writes.
 */
export function parseSignInFieldCountArgs(
  argv: readonly string[],
): SignInFieldCountOptions {
  const options: SignInFieldCountOptions = {
    confirmTarget: null,
    maxTimeMS: DEFAULT_COUNT_MAX_TIME_MS,
  };
  for (const arg of argv) {
    if (arg.startsWith('--confirm-target=')) {
      options.confirmTarget = arg.slice('--confirm-target='.length).trim();
    } else if (arg.startsWith('--max-time-ms=')) {
      const raw = arg.slice('--max-time-ms='.length).trim();
      const value = Number(raw);
      if (
        !/^\d+$/.test(raw) ||
        value < MIN_MAX_TIME_MS ||
        value > MAX_MAX_TIME_MS
      ) {
        throw new Error(
          `--max-time-ms must be a whole number from ${MIN_MAX_TIME_MS} to ${MAX_MAX_TIME_MS}.`,
        );
      }
      options.maxTimeMS = value;
    } else {
      throw new Error(
        `Unknown flag ${arg}. This script never writes, so it takes no --apply, --dry-run or other write flag.`,
      );
    }
  }
  return options;
}
