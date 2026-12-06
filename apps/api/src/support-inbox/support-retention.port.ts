/**
 * The support retention port of the data-access layer (#6468 Part 3).
 * `SupportRetentionService` reads and deletes support threads and their
 * messages only through it. `MongoSupportRetentionAdapter` is the MongoDB
 * side, and every adapter runs the shared contract in
 * `support-retention.port.contract.ts`.
 *
 * A thread id and a member id cross this boundary as 24-character hex
 * strings. Times stay `Date`. No method returns a message or a whole thread:
 * a page of due threads carries three fields, and every other answer is a
 * count or a yes or no, so no text a member wrote and no contact detail
 * reaches the service. The rules of the sweep stay in the service: which
 * threads are kept for an open dispute (a `MissionOrder` read, through
 * `SupportInboxMemberRecordsPort` since #6468 Part 10b), the per-run caps, the report, and the "GoGoCash updates" purge
 * (`CampaignInboxItem` and `CampaignInboxCursor`, through
 * `SupportCampaignInboxPurgePort` since #6468 Part 10c). No method opens a
 * transaction, and no method logs.
 *
 * Every method that fails to reach the store throws. None answers an empty
 * list, zero or `false` for a failure. A thread id that is not 24 hex
 * characters throws too, before any row is touched.
 */

/** A thread whose retention time has come, as the sweep reads it. */
export type SupportRetentionDueThread = {
  /** The thread, as 24 hex characters. */
  id: string;
  /**
   * The member the thread is linked to, as 24 hex characters. `null` when the
   * thread is not linked, whether the field is null or was never stored.
   */
  memberId: string | null;
  /** When the thread fell due: its last activity plus the retention period. */
  retainUntil: Date;
};

/** The place a page of due threads starts after. */
export type SupportRetentionPageAfter = Pick<
  SupportRetentionDueThread,
  'id' | 'retainUntil'
>;

export type SupportRetentionDuePage = {
  /** A thread is due when its retain-until time is not later than this. */
  now: Date;
  /**
   * Start after this thread in (retain-until, id) order, which is the last
   * thread of the page before. `null` starts at the front.
   */
  after: SupportRetentionPageAfter | null;
  /**
   * The most threads the page holds. A positive whole number, and the
   * adapters do not check that: the MongoDB adapter hands it to the driver as
   * the service did before the move (a limit of 0 lists every due thread
   * there), while the in-memory store of the contract specs throws for a limit
   * below 1. The service passes `pageSize`, 200 unless a caller sets it, and
   * neither the cron nor the sweep script does.
   */
  limit: number;
};

export abstract class SupportRetentionPort {
  /**
   * How many threads have no retain-until time: the field was never stored,
   * or it is null. A thread with a time, past or future, is not counted. Every
   * channel and every status counts.
   */
  abstract countUnscheduledThreads(): Promise<number>;

  /**
   * One page of the threads whose retain-until time is not later than
   * `page.now`, oldest first: by retain-until time, then by id. A thread
   * without a retain-until time is never in a page. With `page.after` set, the
   * page holds only the threads that sort strictly after it, so a thread with
   * the same retain-until time and a smaller id is left out, and so is
   * `after` itself. At most `page.limit` threads, from the front of that
   * order. Nothing is written, and nothing but the three fields of
   * `SupportRetentionDueThread` is read.
   */
  abstract listDueThreads(
    page: SupportRetentionDuePage,
  ): Promise<SupportRetentionDueThread[]>;

  /**
   * How many messages thread `threadId` has, whatever their age and whether
   * or not they have a creation time. Another thread's messages are not
   * counted. Nothing is written.
   */
  abstract countMessagesOf(threadId: string): Promise<number>;

  /**
   * Deletes the messages of thread `threadId` that were created at or before
   * `retainUntil`, and those with no creation time, and answers how many it
   * deleted. "No creation time" means the field was never stored: a message
   * whose `createdAt` is stored as null is kept, as the sweep kept it before
   * the move (`{ createdAt: { $exists: false } }` does not match a null, and
   * neither does the `<=` test). No contract case stores one. A message
   * created even one millisecond after `retainUntil` stays, and so does every
   * message of another thread. The age is the creation time, never the update
   * time. The thread row is not touched.
   */
  abstract deleteMessagesUpTo(
    threadId: string,
    retainUntil: Date,
  ): Promise<number>;

  /**
   * Deletes thread `threadId` only while its retain-until time is exactly
   * `retainUntil`, in one write, and answers whether it did. A thread whose
   * time has moved, earlier or later, is kept and so is a thread with no time:
   * the answer is `false`. Another thread with the same time is never
   * deleted. Only the thread row goes: its messages stay.
   */
  abstract deleteThreadIfUnmoved(
    threadId: string,
    retainUntil: Date,
  ): Promise<boolean>;

  /**
   * Deletes every message of thread `threadId`, whatever its age, and answers
   * how many. Another thread's messages stay, and so does the thread row.
   */
  abstract deleteMessagesOf(threadId: string): Promise<number>;
}
