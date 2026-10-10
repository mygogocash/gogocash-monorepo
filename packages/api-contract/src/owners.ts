import type { RouteManifest } from "./manifest.ts";

/**
 * owners.json (migration program §5): which stack serves each op in each
 * environment. Every op not listed under `ops` goes to the environment's
 * `default`. Ownership moves one op at a time, and only through this file.
 */
export const OWNERS_SCHEMA = "gogocash.api-owners.v1";

export type Owner = "nest" | "workers";

export const ENVIRONMENTS = ["preview", "staging", "production"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * The program's Nest-only verification lane: until the production cutover,
 * one environment keeps every op on Nest, because production still runs
 * that code and promote.yml verifies against it.
 */
export const NEST_ONLY_LANES: readonly Environment[] = ["staging"];

export interface EnvironmentOwners {
  readonly default: Owner;
  readonly ops: Readonly<Record<string, Owner>>;
}

export interface OwnersFile {
  readonly schema: typeof OWNERS_SCHEMA;
  readonly environments: Readonly<Record<Environment, EnvironmentOwners>>;
}

export class OwnersError extends Error {
  override readonly name = "OwnersError";
}

function invalid(message: string): never {
  throw new OwnersError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isOwner(value: unknown): value is Owner {
  return value === "nest" || value === "workers";
}

/** Validates an untrusted owners file against the route manifest. */
export function parseOwners(value: unknown, manifest: RouteManifest): OwnersFile {
  if (!isRecord(value) || value.schema !== OWNERS_SCHEMA) {
    return invalid(`schema: expected ${OWNERS_SCHEMA}`);
  }
  if (!isRecord(value.environments)) return invalid("environments: expected an object");
  const names = Object.keys(value.environments).sort();
  if (names.join() !== [...ENVIRONMENTS].sort().join()) {
    return invalid(`environments: expected exactly ${ENVIRONMENTS.join(", ")}`);
  }
  const known = new Set(manifest.routes.map((route) => route.op));
  const environments = {} as Record<Environment, EnvironmentOwners>;
  for (const environment of ENVIRONMENTS) {
    const entry = value.environments[environment];
    const where = `environments.${environment}`;
    if (!isRecord(entry) || !isOwner(entry.default) || !isRecord(entry.ops)) {
      return invalid(`${where}: expected { default: "nest" | "workers", ops: {} }`);
    }
    const ops: Record<string, Owner> = {};
    for (const [op, owner] of Object.entries(entry.ops)) {
      if (!known.has(op)) invalid(`${where}.ops: unknown op ${JSON.stringify(op)}`);
      if (!isOwner(owner)) invalid(`${where}.ops[${JSON.stringify(op)}]: expected "nest" or "workers"`);
      if (owner === entry.default) invalid(`${where}.ops[${JSON.stringify(op)}]: repeats the default`);
      ops[op] = owner;
    }
    if (NEST_ONLY_LANES.includes(environment) && (entry.default !== "nest" || Object.keys(ops).length > 0)) {
      invalid(`${where}: the Nest-only verification lane must keep every op on Nest`);
    }
    environments[environment] = { default: entry.default, ops };
  }
  return { schema: OWNERS_SCHEMA, environments };
}

export function resolveOwner(owners: OwnersFile, environment: Environment, op: string): Owner {
  const entry = owners.environments[environment];
  return Object.hasOwn(entry.ops, op) ? entry.ops[op] : entry.default;
}
