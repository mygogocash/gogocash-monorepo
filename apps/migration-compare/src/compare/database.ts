// The database the compare is scoped to (#3017 K3). The nightly archive is a
// full-instance `mongodump --oplog` (an oplog dump cannot be limited to one
// database), while the #3020 bridge mirrors one database: it refuses a
// MONGO_URI with no explicit database. Every other database in the archive is
// out of scope, so its documents and its window writes are never compared.

/** The databases mongod keeps for itself; never compared. */
export const SYSTEM_DATABASES: ReadonlySet<string> = new Set([
  "admin",
  "config",
  "local",
]);

/** A MongoDB database name: no '.', space, '$', '/', '\\', '"' or NUL. */
const DB_NAME = /^[^./\\ "$\x00]{1,63}$/;

/** True for a database name the compare can be scoped to. */
export function isUserDatabase(name: unknown): name is string {
  return (
    typeof name === "string" &&
    DB_NAME.test(name) &&
    !SYSTEM_DATABASES.has(name)
  );
}
