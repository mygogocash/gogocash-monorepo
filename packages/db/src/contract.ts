// The data contract v0 (contracts/contract.schema.json), as TypeScript types.

export type BsonTypeName =
  | "double"
  | "string"
  | "object"
  | "array"
  | "binData"
  | "undefined"
  | "objectId"
  | "bool"
  | "date"
  | "null"
  | "regex"
  | "dbPointer"
  | "javascript"
  | "symbol"
  | "javascriptWithScope"
  | "int"
  | "timestamp"
  | "long"
  | "decimal"
  | "minKey"
  | "maxKey"
  | "mixed";

export type Source = "code" | "preview" | "live";
export type Disposition =
  "migrate" | "migrate-as-fidelity" | "exclude-ephemeral" | "unknown";

export interface Presence {
  missing: number;
  null: number;
  empty_string: number;
  empty_array: number;
  empty_object: number;
  value: number;
}

export interface ContractPath {
  /** JSON-Pointer-escaped segments; "*" marks an array element. */
  segments: string[];
  declared_types: BsonTypeName[];
  observed_types: Record<string, number> | null;
  presence: Presence | null;
  disposition: Disposition;
  null_meaning_post_flip: "missing" | "null" | "undecided";
  fidelity: "none" | "ejson" | "bson";
  type_tag: boolean;
  money: {
    scale: number;
    scale_kind: "fixed" | "per-currency" | "on-chain";
    currency_field?: string;
  } | null;
  constraints: {
    kind: string;
    mongo_enforced: "yes" | "no" | "unknown";
    ref: string;
  }[];
  source: Source;
}

export interface ContractIndex {
  name: string;
  key: [string, 1 | -1 | "text" | "2dsphere" | "hashed"][];
  unique: boolean;
  sparse: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  collation?: { locale?: string; strength?: number };
  source: Source;
  autoIndex_effective: boolean;
}

export interface Contract {
  contract_version: number;
  transform_version: number;
  relation: "v1";
  namespace: { db: string | null; collection: string };
  source: Source;
  code_refs: { file: string; symbol: string; kind: string }[];
  options: {
    timestamps: boolean;
    autoIndex: boolean;
    versionKey: string | boolean;
    strict: boolean | string;
    collection_resolution: "explicit" | "pluralized";
  };
  paths: ContractPath[];
  indexes: ContractIndex[];
  collection_disposition: Disposition;
}
