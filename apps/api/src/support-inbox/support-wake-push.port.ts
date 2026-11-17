/**
 * The support wake push port of the data-access layer (#6468 Part 2).
 * `SupportWakePushService` claims a member's push slot on a support thread
 * only through it. `MongoSupportWakePushAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in
 * `support-wake-push.port.contract.ts`.
 *
 * The thread id crosses this boundary as a 24-character hex string. Times
 * stay `Date`. The five-minute window, the member's preference and rollout
 * checks, and the push itself stay in the service. The member row it reads
 * for the rollout check is `User`, which moves in #6399. No method opens a
 * transaction, and none returns a thread: the answer is whether the slot was
 * claimed, so no thread or member field reaches the service.
 */

/** One claim of a member's push slot on one thread. */
export type SupportPushSlotClaim = {
  /** The thread, as 24 hex characters. */
  threadId: string;
  /** The time to store as the thread's last push. */
  at: Date;
  /**
   * The newest last-push time that still lets the claim win. A thread whose
   * last push is later than this was pushed to inside the window.
   */
  notAfter: Date;
};

export abstract class SupportWakePushPort {
  /**
   * Claims the push slot of thread `threadId` in one write: when the thread
   * is there, and its last push is unset or not later than `notAfter`, the
   * write stores `at` as its last push. Answers `true` when it did, and
   * `false` when the thread is not there or was pushed to after `notAfter`.
   * The thread is left as it was in the `false` case, and nothing is created.
   * Nothing on the thread changes but its last push and, where the store
   * keeps one, its update time. When two claims on one thread run at once,
   * exactly one answers `true`. A store failure throws; it never answers
   * `false`.
   */
  abstract claimMemberPushSlot(claim: SupportPushSlotClaim): Promise<boolean>;
}
