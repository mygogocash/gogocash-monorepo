/**
 * The admin roster read of the admin email screen, as a port of the
 * data-access layer (#6400 Part 24b). `AdminEmailsService.opsRouting` reads
 * the admins (the `useradmins` collection, which the admin module owns)
 * through it, by the founder's rule of 18 Nov 2026 (#6402 question 2,
 * option A): a module reads another module's records in its own adapter.
 * `MongoAdminEmailRosterAdapter` is the MongoDB side, and every adapter runs
 * `admin-email-roster.port.contract.ts`.
 */

/**
 * One admin as the ops routing screen reads it: the address and the role, as
 * stored (a value that is not a string is answered as it is). No other field,
 * the id included, crosses the port.
 */
export type AdminEmailRosterRow = {
  email?: unknown;
  role?: unknown;
};

export abstract class AdminEmailRosterPort {
  /**
   * Every admin whose role is one of `roles`, in the store's order. Sends
   * `find({ role: { $in: roles } }).select({ _id: 0, email: 1, role: 1 })
   * .lean()`. A store failure throws; it is never an empty roster.
   */
  abstract listOpsRoutingAdmins(
    roles: readonly string[],
  ): Promise<AdminEmailRosterRow[]>;
}
