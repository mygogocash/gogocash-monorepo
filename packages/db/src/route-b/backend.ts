// Route B calibration spike (#3021, plan §9): the DB_BACKEND switch the two
// spiked modules read. Production Nest still does not consult this helper, so
// the scheduler-ownership boot line keeps reporting postgres as mongo(invalid)
// until the flip wires every model. Tests and the spike factory pass an env
// object; they never fall back to ambient process.env for omitted keys.

export const DB_BACKENDS = ["mongo", "postgres"] as const;

export type DbBackend = (typeof DB_BACKENDS)[number];

export class DbBackendError extends Error {
  readonly code = "DB_BACKEND_INVALID";
  constructor(readonly raw: string) {
    super("DB_BACKEND_INVALID");
    this.name = "DbBackendError";
  }
}

/**
 * `mongo` when unset, blank, or the literal `mongo`; `postgres` only for the
 * literal `postgres`. Any other spelling is invalid, not a silent fallback.
 */
export function readDbBackend(
  env: NodeJS.ProcessEnv = {},
): DbBackend {
  const raw = env.DB_BACKEND;
  if (raw === undefined || raw.trim() === "" || raw === "mongo") {
    return "mongo";
  }
  if (raw === "postgres") return "postgres";
  throw new DbBackendError(raw);
}

export function isDbBackend(value: string): value is DbBackend {
  return (DB_BACKENDS as readonly string[]).includes(value);
}
