// @gogocash/db: data contracts v0, the D1 draft DDL emitter (#3044) and the
// D1 write rules, money tables and §4.1 deferral list (#3026).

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
export { emitContract, translateIndexFilter } from "./ddl/emit.ts";
export type { ColumnLayout, EmitOptions, EmitResult } from "./ddl/emit.ts";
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
export {
  appendOnlyTrigger,
  DEFAULT_ROLES,
  DraftRuleError,
  immutablePropTrigger,
  presenceTrigger,
  writeRules,
} from "./ddl/triggers.ts";
export type {
  AppendOnlyOptions,
  ImmutableMode,
  RuleTarget,
  WriteRuleOptions,
} from "./ddl/triggers.ts";
export {
  anomaliesRegister,
  LINK_OWNER,
  linkOwnerTable,
  RESIDUE_CLASSES,
} from "./ddl/money.ts";
export {
  deferralDocument,
  RECIPES,
  renderDeferralList,
} from "./ddl/deferral.ts";
export type {
  DeferralDocument,
  DeferralEntry,
  DeferralSource,
  Recipe,
} from "./ddl/deferral.ts";
export {
  createRouteBStores,
  readDbBackend,
  DbBackendError,
} from "./route-b/index.ts";
export type { DbBackend, RouteBStores } from "./route-b/index.ts";
