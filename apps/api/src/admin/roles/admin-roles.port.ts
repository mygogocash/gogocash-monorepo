import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * AdminRolesPort: the admin role catalog (`admin_roles`) and the holder counts
 * read over the admin accounts, behind the data-access layer (#6402 Part 18).
 * `AdminRoleService` reads and writes the catalog only through it.
 * `MongoAdminRolesAdapter` is the MongoDB side, and every adapter runs
 * `admin-roles.port.contract.ts`.
 *
 * A role row is the catalog entry as stored. A built-in role is stored with
 * `system: true` (the boot seed writes it); a custom role with
 * `system: false`. The role id is unique in the catalog.
 *
 * Every call reads the store: nothing is kept between calls.
 *
 * Failures: a store failure rejects with the store's own error. No read
 * answers null, false, an empty list or a count for a store that is down, and
 * no method logs.
 *
 * Writes inside a run (`insertCustomRole`, `updateCustomRole`,
 * `deleteCustomRole`) take the run's token and commit or roll back with it.
 * A write the store refuses as a duplicate ends the run: it rejects with
 * `DuplicateKeyError` and nothing of the run is committed.
 */

/** A catalog row as stored, with the fields the service reads. */
export type AdminRoleRow = {
  roleId: string;
  label: string;
  description?: string;
  system: boolean;
  permissions?: string[];
};

/** A catalog row's id and label, as the label check reads them. */
export type AdminRoleLabelRow = {
  roleId: string;
  label?: string;
};

/** One group of the admin accounts by their stored role. */
export type AdminRoleHolderCount = {
  /** The stored role; null for accounts stored with no role or a null one. */
  _id?: string | null;
  count?: number;
};

/** A built-in role, as the boot seed writes it. */
export type AdminBuiltInRoleSeed = {
  roleId: string;
  label: string;
  description: string;
  permissions: string[];
};

/** A new custom role. */
export type AdminNewCustomRole = {
  roleId: string;
  label: string;
  description: string;
  permissions: string[];
};

/** The fields a custom role edit sets; a field left out is not written. */
export type AdminCustomRolePatch = {
  label?: string;
  description?: string;
  permissions?: string[];
};

export abstract class AdminRolesPort {
  /**
   * Stores the built-in role under its id: a row of that id, custom or not,
   * takes the role's label, description and permissions and becomes a
   * built-in (`system: true`); with no such row, one is added. No other row
   * changes.
   */
  abstract upsertBuiltInRole(role: AdminBuiltInRoleSeed): Promise<void>;

  /** Every catalog row, built-in and custom, by role id ascending. */
  abstract listRoles(): Promise<AdminRoleRow[]>;

  /** The custom role of that id, or null (also for a built-in of that id). */
  abstract findCustomRole(roleId: string): Promise<AdminRoleRow | null>;

  /** True when a custom role of that id is stored; false for a built-in. */
  abstract customRoleExists(roleId: string): Promise<boolean>;

  /** The catalog row of that id, built-in or custom, or null. */
  abstract findRole(roleId: string): Promise<AdminRoleRow | null>;

  /** The id and label of every catalog row, built-in and custom. */
  abstract listRoleLabels(): Promise<AdminRoleLabelRow[]>;

  /** True when any catalog row, built-in or custom, holds that id. */
  abstract roleIdTaken(roleId: string): Promise<boolean>;

  /** Adds a custom role (`system: false`) inside the run. */
  abstract insertCustomRole(
    role: AdminNewCustomRole,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Sets the patch's fields on the custom role of that id inside the run, and
   * answers the row after the write; null when no custom role has that id (a
   * built-in of that id is not written).
   */
  abstract updateCustomRole(
    roleId: string,
    patch: AdminCustomRolePatch,
    tx: TransactionToken,
  ): Promise<AdminRoleRow | null>;

  /**
   * Deletes the custom role of that id inside the run. True when it deleted
   * one; false when no custom role has that id (a built-in is kept).
   */
  abstract deleteCustomRole(
    roleId: string,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * The admin accounts grouped by their stored role, one count per role, in
   * no set order. An adapter built without the admin accounts store answers
   * no groups.
   */
  abstract countHoldersByRole(): PromiseLike<AdminRoleHolderCount[]>;
}
