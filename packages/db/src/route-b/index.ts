import type { DbBackend } from "./backend.ts";
import { PostgresCountryStore } from "./countries/pg-store.ts";
import { MongoCountryStore } from "./countries/mongo-store.ts";
import type { CountryStore } from "./countries/types.ts";
import { PostgresLegalStore } from "./legal/pg-store.ts";
import { MongoLegalStore } from "./legal/mongo-store.ts";
import type { LegalStore } from "./legal/types.ts";
import type { SqlClient } from "./sql.ts";

export { readDbBackend, DbBackendError, isDbBackend, DB_BACKENDS } from "./backend.ts";
export type { DbBackend } from "./backend.ts";
export {
  DuplicateKeyError,
  isDuplicateKey,
  isDraftUniquenessError,
} from "./errors.ts";
export type { LegalStore } from "./legal/types.ts";
export type { CountryStore } from "./countries/types.ts";
export type { SqlClient } from "./sql.ts";

export interface RouteBStores {
  readonly backend: DbBackend;
  readonly legal: LegalStore;
  readonly countries: CountryStore;
}

export function createRouteBStores(
  backend: DbBackend,
  sql?: SqlClient,
): RouteBStores {
  if (backend === "mongo") {
    return {
      backend,
      legal: new MongoLegalStore(),
      countries: new MongoCountryStore(),
    };
  }
  if (sql === undefined) {
    throw new Error("POSTGRES_CLIENT_REQUIRED");
  }
  return {
    backend,
    legal: new PostgresLegalStore(sql),
    countries: new PostgresCountryStore(sql),
  };
}
