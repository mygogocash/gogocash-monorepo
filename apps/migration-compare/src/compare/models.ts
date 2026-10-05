// Which model each namespace is compared under (#3017 K3). The rules and the
// contract loader are packages/data-model/src/roundtrip/namespaces.ts, the
// same code the D2 roundtrip uses, so the nightly compare can never resolve
// a namespace differently from the check that proved the transforms:
// 'contract', 'excluded' (exclude-ephemeral: counted, never compared) or
// 'raw-only'. A contracted namespace also carries the names its contract
// declares, so diff paths print only declared names.
//
// Errors name a code and a contract file only.

import type { Contract } from "../../../../packages/db/src/contract.ts";
import {
  modelFor,
  type TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import {
  CODE_CONTRACTS,
  loadCodeContracts,
  resolveNamespace,
  type NamespaceModelKind,
} from "../../../../packages/data-model/src/roundtrip/namespaces.ts";
import type { DeclaredNames } from "../../../../packages/data-model/src/roundtrip/report-path.ts";

export interface NamespaceModel {
  readonly ns: string;
  readonly db: string;
  readonly collection: string;
  readonly kind: NamespaceModelKind;
  readonly contract: Contract | null;
  /** Declared names for value-free paths; null for a raw-only namespace. */
  readonly declared: DeclaredNames | null;
  /** The D2 transform model of a 'contract' namespace (cached; may throw). */
  typedModel(): TransformModel;
}

export type CompareInputErrorCode =
  | "contracts-unreadable"
  | "contract-unreadable"
  | "contract-invalid"
  | "contract-duplicate"
  | "t0-invalid"
  | "database-invalid"
  | "batch-size-invalid"
  | "diff-cap-invalid"
  | "dispose-not-bytes";

/** A bad option or contract. The message holds a code and a file name only. */
export class CompareInputError extends Error {
  readonly code: CompareInputErrorCode;

  constructor(code: CompareInputErrorCode, file?: string) {
    super(file === undefined ? code : `${code}: ${file}`);
    this.name = "CompareInputError";
    this.code = code;
  }
}

/** 'db.coll' split at its first dot, as Mongo spells a namespace. */
function splitNamespace(ns: string): { db: string; collection: string } {
  const dot = ns.indexOf(".");
  return dot < 0
    ? { db: ns, collection: "" }
    : { db: ns.slice(0, dot), collection: ns.slice(dot + 1) };
}

/** A resolver over the contracts in `dir`; each namespace resolves once. */
export function namespaceModels(dir: string | URL = CODE_CONTRACTS): {
  readonly contracts: number;
  resolve(ns: string): NamespaceModel;
} {
  const contracts = loadCodeContracts(
    dir,
    (code, file) => new CompareInputError(code, file),
  );
  const resolved = new Map<string, NamespaceModel>();
  return {
    contracts: contracts.size,
    resolve(ns: string): NamespaceModel {
      const cached = resolved.get(ns);
      if (cached !== undefined) return cached;
      const { db, collection } = splitNamespace(ns);
      const { kind, contract, declared } = resolveNamespace(
        contracts,
        db,
        collection,
      );
      let typed:
        | { ok: true; model: TransformModel }
        | { ok: false; error: unknown }
        | null = null;
      const model: NamespaceModel = {
        ns,
        db,
        collection,
        kind,
        contract,
        declared,
        typedModel(): TransformModel {
          if (contract === null) throw new TypeError("no-contract");
          if (typed === null) {
            try {
              typed = { ok: true, model: modelFor(contract) };
            } catch (error) {
              typed = { ok: false, error };
            }
          }
          if (!typed.ok) throw typed.error;
          return typed.model;
        },
      };
      resolved.set(ns, model);
      return model;
    },
  };
}
