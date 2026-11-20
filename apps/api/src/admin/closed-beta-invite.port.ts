/**
 * ClosedBetaInvitePort: the data-access port of the root file
 * `admin/closed-beta-invite.service.ts` (#6402 Part 8).
 * `ClosedBetaInviteService` reads the store only through it, and
 * `MongoClosedBetaInviteAdapter` is the MongoDB side; every adapter runs
 * `closed-beta-invite.port.contract.ts`. Nothing here writes.
 *
 * Its one method is the read the service sent before the move, call for
 * call. Members belong to `user`; the invite sender reads them here as it did
 * before the move (#6402 question 2, option A).
 *
 * A store failure rejects: the method never answers null for a database that
 * is down. It never throws at once (a read that cannot even be built rejects
 * too), and it never logs.
 */
export abstract class ClosedBetaInvitePort {
  /**
   * The id of a member whose stored `email` is `email`, as a whole address
   * (not a part of a longer one), case ignored, every character matching
   * itself (no pattern). Null when no member has it. When several members
   * match (addresses that differ only in case), which one answers is not
   * promised. The id crosses as text: an id stored as an ObjectId as 24
   * lower-case hex characters, any other stored id as its text.
   */
  abstract findMemberIdByEmail(email: string): Promise<string | null>;
}
