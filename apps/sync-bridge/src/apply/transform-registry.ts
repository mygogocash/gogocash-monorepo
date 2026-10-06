// Which transform a namespace gets (#3020 S2; plan sections 3, 3.1 and 4).
//
// A code contract (packages/db/contracts/code) decides it by collection name:
// a contracted namespace gets its D2 codec model and the Postgres schema its
// domain resolves to; an exclude-ephemeral collection is written nowhere; a
// collection with no contract lands in raw.docs only. With a disposition
// register, applyDisposition rewrites each post-image before raw.docs and
// toPg see it.
//
// Contracts and domains are read and validated once, at construction, so a
// bad contract or an unmapped domain fails at start rather than mid-stream.
// Models are built on first use and cached.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyDisposition,
  modelFor,
  type DispositionRegister,
  type TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import { validateContract, type Contract } from "../../../../packages/db/src/index.ts";
import {
  parseDomains,
  resolveDomain,
  type Domains,
} from "../../../../packages/db/src/ddl/domains.ts";
import { HaltError, type TypedTarget } from "./bind.ts";

/** A contracted namespace's target, or how an uncontracted one is handled. */
export type NsResolution = TypedTarget | "excluded" | "raw-only";

export interface TransformRegistry {
  /** How the namespace `db.coll` is written. */
  resolve(ns: string): NsResolution;
  /**
   * The post-image raw.docs stores and toPg reads: applyDisposition's output
   * with a register, the input itself without one. Throws a HaltError.
   */
  dispose(ns: string, doc: Uint8Array): Uint8Array;
  /**
   * True when dispose may rewrite the namespace's post-images, so raw.docs
   * holds a disposed image rather than the source's. Optional: a registry
   * without it is treated as disposing, which forbids a raw.docs rebuild base.
   */
  disposes?(ns: string): boolean;
}

export interface TransformRegistryOptions {
  /** Defaults to packages/db/contracts/code. */
  readonly contractsDir?: string | URL;
  /** Defaults to packages/db/ddl/domains.json. */
  readonly domainsFile?: string | URL;
  /** The parsed disposition register; null or absent applies none. */
  readonly register?: DispositionRegister | null;
  /** The key for the register's hmac rows (at least 32 bytes). */
  readonly hmacKey?: Uint8Array;
}

export type RegistryErrorCode =
  | "contracts-unreadable"
  | "contract-unreadable"
  | "contract-invalid"
  | "contract-duplicate"
  | "domains-invalid"
  | "domain-unmapped";

/** A start-up failure: the code and a file or collection name, never contract content. */
export class RegistryError extends Error {
  readonly code: RegistryErrorCode;

  constructor(code: RegistryErrorCode, file?: string) {
    super(file === undefined ? code : `${code} ${file}`);
    this.name = "RegistryError";
    this.code = code;
  }
}

const ROOT = new URL("../../../../", import.meta.url);
const CONTRACTS = new URL("packages/db/contracts/code/", ROOT);
const DOMAINS = new URL("packages/db/ddl/domains.json", ROOT);

const pathOf = (location: string | URL) =>
  location instanceof URL ? fileURLToPath(location) : location;

interface Entry {
  readonly contract: Contract;
  /** Null for an excluded contract, which has no table. */
  readonly schema: string | null;
}

function loadContracts(dir: string | URL): Map<string, Contract> {
  const path = pathOf(dir);
  let names: string[];
  try {
    names = readdirSync(path)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    throw new RegistryError("contracts-unreadable");
  }
  const contracts = new Map<string, Contract>();
  for (const name of names) {
    let candidate: unknown;
    try {
      candidate = JSON.parse(readFileSync(join(path, name), "utf8"));
    } catch {
      throw new RegistryError("contract-unreadable", name);
    }
    const checked = validateContract(candidate);
    if (!checked.ok) throw new RegistryError("contract-invalid", name);
    const collection = checked.contract.namespace.collection;
    if (contracts.has(collection)) throw new RegistryError("contract-duplicate", name);
    contracts.set(collection, checked.contract);
  }
  return contracts;
}

/** The error codes the data-model raises, matched by name across module copies. */
const CODED = new Set([
  "TransformError",
  "DispositionError",
  "UnregisteredFieldError",
  "BsonWalkError",
  "StrayError",
  "EchoError",
]);

/**
 * A HaltError for anything a transform or the register threw: its code when
 * it is one of the data-model's coded errors, otherwise a fixed code. The
 * original message is dropped, because a path rendered from a stored key can
 * read like a value.
 */
export function haltOf(error: unknown, ns: string | null, fallback = "transform-failed"): HaltError {
  if (error instanceof HaltError) return error;
  if (typeof error === "object" && error !== null) {
    const { name, code } = error as { name?: unknown; code?: unknown };
    if (typeof name === "string" && CODED.has(name) && typeof code === "string") {
      return new HaltError(code, ns);
    }
  }
  return new HaltError(fallback, ns);
}

export function createTransformRegistry(
  options: TransformRegistryOptions = {},
): TransformRegistry {
  const contracts = loadContracts(options.contractsDir ?? CONTRACTS);
  let domains: Domains;
  try {
    domains = parseDomains(
      JSON.parse(readFileSync(pathOf(options.domainsFile ?? DOMAINS), "utf8")),
    );
  } catch {
    throw new RegistryError("domains-invalid");
  }
  const entries = new Map<string, Entry>();
  for (const [collection, contract] of contracts) {
    if (contract.collection_disposition === "exclude-ephemeral") {
      entries.set(collection, { contract, schema: null });
      continue;
    }
    try {
      entries.set(collection, { contract, schema: resolveDomain(contract, domains) });
    } catch {
      throw new RegistryError("domain-unmapped", collection);
    }
  }
  const register = options.register ?? null;
  const hmacKey = options.hmacKey;
  const resolved = new Map<string, NsResolution>();

  const split = (ns: string) => {
    const dot = ns.indexOf(".");
    if (dot <= 0 || dot === ns.length - 1) throw new HaltError("ns-malformed", ns);
    return { db: ns.slice(0, dot), collection: ns.slice(dot + 1) };
  };

  return {
    resolve(ns) {
      const cached = resolved.get(ns);
      if (cached !== undefined) return cached;
      const { db, collection } = split(ns);
      const entry = entries.get(collection);
      let resolution: NsResolution;
      if (
        entry === undefined ||
        (entry.contract.namespace.db !== null && entry.contract.namespace.db !== db)
      ) {
        resolution = "raw-only";
      } else if (entry.schema === null) {
        resolution = "excluded";
      } else {
        let model: TransformModel;
        try {
          model = modelFor(entry.contract);
        } catch (error) {
          throw haltOf(error, ns);
        }
        resolution = { model, schema: entry.schema };
      }
      resolved.set(ns, resolution);
      return resolution;
    },

    disposes: () => register !== null,

    dispose(ns, doc) {
      if (register === null) return doc;
      const { collection } = split(ns);
      try {
        return applyDisposition(doc, register, {
          collection,
          ...(hmacKey === undefined ? {} : { hmacKey }),
        });
      } catch (error) {
        throw haltOf(error, ns, "disposition-failed");
      }
    },
  };
}
