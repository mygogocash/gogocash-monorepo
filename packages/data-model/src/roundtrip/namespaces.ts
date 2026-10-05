// Which model a namespace is checked under, shared by the D2 roundtrip
// (./run.ts) and the nightly compare (apps/migration-compare, #3017), so the
// two can never resolve a namespace differently:
//   - a code contract (packages/db/contracts/code, keyed by
//     namespace.collection and checked with validateContract) names the
//     collection, and its namespace.db is null or equal to the namespace's
//     database: 'contract';
//   - that contract's collection_disposition is exclude-ephemeral:
//     'excluded', counted and never transformed or compared;
//   - no contract names it: 'raw-only'.
// A contracted namespace also carries the names its contract declares, so a
// report prints only declared names (./report-path.ts).
//
// Loading errors are raised through the caller's own error class and name a
// code and a contract file only.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Contract } from "../../../db/src/contract.ts";
import { validateContract } from "../../../db/src/validate-contract.ts";
import { declaredNamesOf, type DeclaredNames } from "./report-path.ts";

/** packages/db/contracts/code, the default contracts directory. */
export const CODE_CONTRACTS = new URL(
  "../../../db/contracts/code/",
  import.meta.url,
);

export type ContractLoadErrorCode =
  | "contracts-unreadable"
  | "contract-unreadable"
  | "contract-invalid"
  | "contract-duplicate";

export type NamespaceModelKind = "contract" | "raw-only" | "excluded";

export interface ResolvedNamespace {
  readonly db: string;
  readonly collection: string;
  readonly kind: NamespaceModelKind;
  /** The collection's code contract, or null for the raw-only model. */
  readonly contract: Contract | null;
  /** Declared names for value-free paths; null keeps relation v1's paths. */
  readonly declared: DeclaredNames | null;
}

/**
 * The code contracts in `dir`, by collection name. `fail` builds the error
 * thrown for a code and, when there is one, the contract's file name.
 */
export function loadCodeContracts(
  dir: string | URL,
  fail: (code: ContractLoadErrorCode, file?: string) => Error,
): ReadonlyMap<string, Contract> {
  const path = dir instanceof URL ? fileURLToPath(dir) : dir;
  let names: string[];
  try {
    names = readdirSync(path)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    throw fail("contracts-unreadable");
  }
  const contracts = new Map<string, Contract>();
  for (const name of names) {
    let candidate: unknown;
    try {
      candidate = JSON.parse(readFileSync(join(path, name), "utf8"));
    } catch {
      throw fail("contract-unreadable", name);
    }
    const checked = validateContract(candidate);
    if (!checked.ok) throw fail("contract-invalid", name);
    const collection = checked.contract.namespace.collection;
    if (contracts.has(collection)) throw fail("contract-duplicate", name);
    contracts.set(collection, checked.contract);
  }
  return contracts;
}

/** The model the namespace `db`.`collection` is checked under. */
export function resolveNamespace(
  contracts: ReadonlyMap<string, Contract>,
  db: string,
  collection: string,
): ResolvedNamespace {
  const found = contracts.get(collection);
  const contract =
    found !== undefined &&
    (found.namespace.db === null || found.namespace.db === db)
      ? found
      : null;
  return {
    db,
    collection,
    kind:
      contract === null
        ? "raw-only"
        : contract.collection_disposition === "exclude-ephemeral"
          ? "excluded"
          : "contract",
    contract,
    declared: contract === null ? null : declaredNamesOf(contract),
  };
}
