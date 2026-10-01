// @gogocash/db: data contracts v0 and the D1 draft DDL emitter (#3044).

export type {
  BsonTypeName,
  Contract,
  ContractIndex,
  ContractPath,
  Disposition,
  Presence,
  Source,
} from "./contract.ts";
export { validateContract } from "./validate-contract.ts";
export type { ContractError } from "./validate-contract.ts";
export { emitContract } from "./ddl/emit.ts";
export type { EmitOptions, EmitResult } from "./ddl/emit.ts";
export {
  MAX_IDENTIFIER_BYTES,
  pgName,
  quoteIdent,
  uniqueNames,
} from "./ddl/identifiers.ts";
export {
  translatePartialFilter,
  UnsupportedFilterError,
} from "./ddl/partial-filter.ts";
