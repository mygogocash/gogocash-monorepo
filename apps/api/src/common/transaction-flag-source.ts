import mongoose from 'mongoose';
import type { AdminV2TransactionFlagSource } from '@gogocash/contracts';

/**
 * #5305: who set a conversion's or withdrawal's flag.
 *
 * The system holds a row by setting `flagged: true` with a machine
 * `flag_reason` (postback attribution and integrity holds, ingest holds,
 * on-chain withdrawal records). An admin flags one through
 * `PUT /admin/transactions/:id/flag`, which writes the note to
 * `admin_flag_reason` and never touches `flag_reason` (#1714). Both write
 * `flag_source` from #5305 on, so the Transactions row can say who set the
 * flag and an admin's Remove flag can be refused for the system's
 * (`SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED`).
 *
 * Every system flag goes through `systemFlag()`. The audit spec
 * `system-flag-source-inventory.spec.ts` fails on any other `flagged: true`
 * write, so a new hold cannot forget its source.
 */

/** The source the system's own flags are stamped with. */
export const SYSTEM_FLAG_SOURCE = 'system' as const;

/** The source an admin's Flag stamps on a row that was not flagged. */
export const ADMIN_FLAG_SOURCE = 'admin' as const;

/**
 * The fields every system flag writes together: the flag, the machine reason
 * and the system's source. A fresh object each call.
 */
export function systemFlag(reason: string): {
  flagged: true;
  flag_reason: string;
  flag_source: typeof SYSTEM_FLAG_SOURCE;
} {
  return {
    flagged: true,
    flag_reason: reason,
    flag_source: SYSTEM_FLAG_SOURCE,
  };
}

/** The stored fields that say who set a flag. */
type FlagFacts = {
  readonly flagged?: unknown;
  readonly flag_source?: unknown;
  readonly flag_reason?: unknown;
};

/** A machine reason with something in it. */
function hasSystemReason(reason: unknown): boolean {
  return typeof reason === 'string' && /\S/.test(reason);
}

/**
 * Who set a stored row's flag; null when the row is not flagged.
 *
 * - Stamped `admin`: an admin's flag.
 * - Stamped `system`, or with any value no writer sets: the system's (fail
 *   closed, so an odd value can never make a hold removable).
 * - No stamp (a flag stored before #5305): the system's when the row keeps a
 *   machine `flag_reason`, else an admin's. Every system flag has always
 *   written its reason with the flag. The reverse can be wrong: a released
 *   hold keeps its reason for the record, so an admin's later flag on that
 *   row reads as the system's. That errs on the side of keeping the hold.
 */
export function flagSourceOf(
  row: FlagFacts,
): AdminV2TransactionFlagSource | null {
  if (row.flagged !== true) return null;
  if (row.flag_source === ADMIN_FLAG_SOURCE) return ADMIN_FLAG_SOURCE;
  if (row.flag_source === undefined || row.flag_source === null) {
    return hasSystemReason(row.flag_reason)
      ? SYSTEM_FLAG_SOURCE
      : ADMIN_FLAG_SOURCE;
  }
  return SYSTEM_FLAG_SOURCE;
}

/**
 * The Mongo twin of `flagSourceOf(row) === 'system'`, for a write that must
 * not land on a system flag (`$nor: [systemFlagMongoMatch()]`). Built fresh
 * on every call, because Mongoose changes the filters it is given.
 * `flag_source: null` matches a missing field too, and `$nin` with null in it
 * matches neither, as `flagSourceOf` reads them.
 */
export function systemFlagMongoMatch(): Record<string, unknown> {
  return {
    flagged: true,
    $or: [
      { flag_source: mongoose.trusted({ $nin: [null, ADMIN_FLAG_SOURCE] }) },
      {
        flag_source: null,
        flag_reason: mongoose.trusted({ $type: 'string', $regex: /\S/ }),
      },
    ],
  };
}

/** The stored fields that say what an admin's note was written for. */
type NoteFacts = FlagFacts & {
  /** The `flagged` value the admin sent with the note (#5305). */
  readonly admin_flag_reason_flagged?: unknown;
};

/**
 * Whether the admin's stored note still describes the row's flag (#5305 item
 * 4): a note sent with Flag while the row is flagged, or with Remove flag
 * while it is not. A note the flag has since moved past is not: a Remove flag
 * note once the system flags the row again, a Flag note once the system lifts
 * the flag.
 *
 * A note stored before #5305 carries no marker. The system stamps its source
 * on every flag it sets from #5305 on, so a row with a stamp (the system
 * flagged it, and possibly lifted it again, after the note) no longer reads
 * the old note as current; one with none reads it as before.
 */
export function adminNoteIsCurrent(row: NoteFacts): boolean {
  const flaggedWith = row.admin_flag_reason_flagged;
  if (typeof flaggedWith === 'boolean') {
    return flaggedWith === (row.flagged === true);
  }
  return row.flag_source === undefined || row.flag_source === null;
}
