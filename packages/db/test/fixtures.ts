// Synthetic contract builders shared by the DDL specs. Every contract they
// return passes validateContract, so a spec cannot drift from the schema.

import { expect } from "vitest";

import type { Contract, ContractIndex, ContractPath } from "../src/contract.ts";
import { validateContract } from "../src/validate-contract.ts";

export function path(
  segments: string[],
  declared_types: ContractPath["declared_types"],
  overrides: Partial<ContractPath> = {},
): ContractPath {
  return {
    segments,
    declared_types,
    observed_types: null,
    presence: null,
    disposition: "migrate",
    null_meaning_post_flip: "undecided",
    fidelity: declared_types.includes("mixed") ? "ejson" : "none",
    type_tag: declared_types.filter((t) => t !== "null").length > 1,
    money: null,
    constraints: [],
    source: "code",
    ...overrides,
  };
}

export function index(
  name: string,
  key: ContractIndex["key"],
  overrides: Partial<ContractIndex> = {},
): ContractIndex {
  return {
    name,
    key,
    unique: false,
    sparse: false,
    source: "code",
    autoIndex_effective: true,
    ...overrides,
  };
}

export function contract(
  collection: string,
  paths: ContractPath[],
  indexes: ContractIndex[] = [],
  overrides: Partial<Contract> = {},
): Contract {
  const built: Contract = {
    contract_version: 1,
    transform_version: 0,
    relation: "v1",
    namespace: { db: null, collection },
    source: "code",
    code_refs: [],
    options: {
      timestamps: true,
      autoIndex: true,
      versionKey: "__v",
      strict: true,
      collection_resolution: "explicit",
    },
    paths,
    indexes,
    collection_disposition: "migrate",
    ...overrides,
  };
  const valid = validateContract(built);
  expect(valid.ok, JSON.stringify(valid)).toBe(true);
  return built;
}

/** A raw-only collection: no model, so no paths and an unknown disposition. */
export function rawOnly(collection: string, file: string): Contract {
  return contract(collection, [], [], {
    code_refs: [{ file, symbol: `'${collection}'`, kind: "raw-collection" }],
    options: {
      timestamps: false,
      autoIndex: false,
      versionKey: false,
      strict: false,
      collection_resolution: "explicit",
    },
    collection_disposition: "unknown",
  });
}

export const OBJECT_ID = path(["_id"], ["objectId"]);
