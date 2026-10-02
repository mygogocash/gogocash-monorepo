// Which Postgres schema (domain) each contract's table goes in, from
// ddl/domains.json. Resolution order: a per-collection override, then the
// longest module prefix of the contract's createForClass file under
// apps/api/src, then the module of its first raw-collection reference under
// apps/api/src. Anything left over fails closed, so a new collection cannot
// land in the draft without a reviewed domain.

import type { Contract } from "../contract.ts";

export interface Domains {
  readonly version: 1;
  /** Postgres schema name to the approved-program wave it flips in. */
  readonly schemas: Readonly<Record<string, string>>;
  /** Module path under apps/api/src to a schema name. */
  readonly modules: Readonly<Record<string, string>>;
  /** Collection to a schema name, ahead of any module rule. */
  readonly collections: Readonly<Record<string, string>>;
}

export class DomainError extends Error {
  readonly code: "DOMAINS_INVALID" | "DOMAIN_UNMAPPED";
  constructor(code: "DOMAINS_INVALID" | "DOMAIN_UNMAPPED", detail: string) {
    super(`${code} ${detail}`);
    this.name = "DomainError";
    this.code = code;
  }
}

const SCHEMA_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const RESERVED = new Set(["sync", "raw", "public", "information_schema"]);
const SOURCE_ROOT = "apps/api/src/";

function isRecordOf(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}

/** Validates domains.json; keys starting with `_` are review notes and ignored. */
export function parseDomains(value: unknown): Domains {
  const fail = (detail: string): never => {
    throw new DomainError("DOMAINS_INVALID", detail);
  };
  if (typeof value !== "object" || value === null)
    fail("root is not an object");
  const doc = value as Record<string, unknown>;
  for (const key of Object.keys(doc)) {
    if (
      !key.startsWith("_") &&
      !["version", "schemas", "modules", "collections"].includes(key)
    ) {
      fail(`unknown key ${key}`);
    }
  }
  if (doc.version !== 1) fail("version must be 1");
  const { schemas, modules, collections } = doc;
  if (
    !isRecordOf(schemas) ||
    !isRecordOf(modules) ||
    !isRecordOf(collections)
  ) {
    fail("schemas, modules and collections must map strings to strings");
  }
  for (const name of Object.keys(schemas as Record<string, string>)) {
    if (
      !SCHEMA_NAME.test(name) ||
      RESERVED.has(name) ||
      name.startsWith("pg_")
    ) {
      fail(`schema name ${name} is not allowed`);
    }
  }
  for (const [kind, map] of [
    ["module", modules],
    ["collection", collections],
  ] as const) {
    for (const [key, schema] of Object.entries(map as Record<string, string>)) {
      if (!Object.prototype.hasOwnProperty.call(schemas, schema)) {
        fail(`${kind} ${key} maps to undeclared schema ${schema}`);
      }
    }
  }
  return doc as unknown as Domains;
}

function moduleSchema(domains: Domains, file: string): string | null {
  if (!file.startsWith(SOURCE_ROOT)) return null;
  const directories = file.slice(SOURCE_ROOT.length).split("/").slice(0, -1);
  for (let length = directories.length; length >= 1; length -= 1) {
    const schema = domains.modules[directories.slice(0, length).join("/")];
    if (schema !== undefined) return schema;
  }
  return null;
}

export function resolveDomain(contract: Contract, domains: Domains): string {
  const collection = contract.namespace.collection;
  const override = domains.collections[collection];
  if (override !== undefined) return override;
  const refs = [...contract.code_refs].sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : 0,
  );
  // A model's domain is its schema file's module; a raw reference elsewhere
  // never decides it. Only raw-only collections fall back to raw references.
  const model = refs.find((ref) => ref.kind === "createForClass");
  const schema = model
    ? moduleSchema(domains, model.file)
    : (refs
        .filter((ref) => ref.kind === "raw-collection")
        .map((ref) => moduleSchema(domains, ref.file))
        .find((found) => found !== null) ?? null);
  if (schema === null) throw new DomainError("DOMAIN_UNMAPPED", collection);
  return schema;
}

/** Collection overrides that name no contract: stale entries widen nothing but mislead. */
export function staleOverrides(
  domains: Domains,
  collections: ReadonlySet<string>,
): string[] {
  return Object.keys(domains.collections)
    .filter((collection) => !collections.has(collection))
    .sort();
}
