import {
  countUngatherableUsersPostgres,
  gatherForUserPostgres,
  listUserIdsPostgres,
  type PostgresGatherSource,
} from "./gather-postgres.ts";

/**
 * ParitySide-shaped Postgres adapter for the every-user driver. Kept local to
 * migration-compare so apps/api never imports `pg`. The api driver's
 * `ParitySide` contract is the same field set.
 */
export type PostgresParitySide = {
  readonly backend: "postgres";
  listUserIds(after: string | null, limit: number): Promise<readonly string[]>;
  countUngatherableUsers(): Promise<number>;
  gather(userId: string): ReturnType<typeof gatherForUserPostgres>;
  snapshot?: () => string | null;
};

export function postgresParitySide(
  source: PostgresGatherSource,
  options?: { readonly snapshot?: () => string | null },
): PostgresParitySide {
  const side: PostgresParitySide = {
    backend: "postgres",
    listUserIds: (after, limit) => listUserIdsPostgres(source, after, limit),
    countUngatherableUsers: () => countUngatherableUsersPostgres(source),
    gather: (userId) => gatherForUserPostgres(source, userId),
  };
  if (options?.snapshot) {
    return { ...side, snapshot: options.snapshot };
  }
  return side;
}
