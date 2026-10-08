// Public surface for I9 erasure-ledger replay (#3390). Keep this list to
// what callers and tests import — knip treats unused barrel re-exports as
// dead code.

export { applyErasureToPostgres } from "./apply-pg.ts";
export { hmacContact } from "./hmac.ts";
export { userIdFromHex } from "./ids.ts";
export { listErasureEntriesNewerThan, recordErasure } from "./ledger.ts";
export {
  listMongoErasureEntriesNewerThan,
  recordMongoErasure,
  syncMongoLedgerIntoPostgres,
} from "./mongo-ledger.ts";
export { ERASURE_EXIT, erasureReplayMain } from "./cli.ts";
export { ERASURE_REPLAY_STEP_ID, runErasureReplay } from "./replay.ts";
export { scanErasedSubjects } from "./scan.ts";
