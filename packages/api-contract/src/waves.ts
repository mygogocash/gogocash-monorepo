import type { RouteManifest } from "./manifest.ts";

/**
 * waves.json (migration program §6, "Wave phases P3–P9"): which ops move
 * from Nest to Workers together. A wave is a transaction cluster. The drift
 * test (test/waves.spec.ts) places each route by its module (domains.json)
 * and by handler rules that name the service calls which write a later
 * wave's tables (a read stays in its module's wave); it pins the table
 * placements (domains.json collections and splits). owners.json flips a
 * wave's ops. Every route sits in exactly one wave or one bucket.
 */
export const WAVES_SCHEMA = "gogocash.api-waves.v1";

export const WAVE_IDS = ["W1", "W2", "W3", "W4", "W5", "W6", "W7"] as const;
export type WaveId = (typeof WAVE_IDS)[number];

/**
 * Buckets hold the ops no wave ports. `retire`: deleted instead of ported
 * (shrink before port, program §6). `stays-nest-until-<W1..W7|P10>`: served
 * by Nest until that wave takes the op, or until P10 retires Nest.
 */
export const BUCKET_PATTERN = /^(retire|stays-nest-until-(W[1-7]|P10))$/;

export interface Wave {
  /** The Postgres schema (domain) the wave's tables live in: the first of `domains`. */
  readonly domain: string;
  /** Every Postgres schema the wave owns, `domain` first. W3 owns engagement and spend. */
  readonly domains: readonly string[];
  /** Ops as packages/api-contract names them, sorted. */
  readonly ops: readonly string[];
  /**
   * The later wave whose switch routes this wave's ops. A wave name routes every op (W6 builds and shadows its ops, and W7's
   * switch routes them). A map routes only the held ops it names, each with a later wave (W5 holds POST /offer to W7). Null
   * when this wave's own switch routes its ops.
   */
  readonly flips_with: WaveId | Readonly<Partial<Record<string, WaveId>>> | null;
}

export interface WavesFile {
  readonly schema: typeof WAVES_SCHEMA;
  readonly waves: Readonly<Partial<Record<WaveId, Wave>>>;
  /** Bucket name → op → why no wave ports it. Empty when the file has no buckets. */
  readonly buckets: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export class WavesError extends Error {
  override readonly name = "WavesError";
}

function invalid(message: string): never {
  throw new WavesError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True when `wave` names a real wave after `id`: a wave flips only with a later one. */
function isLaterWave(id: string, wave: string): boolean {
  return (WAVE_IDS as readonly string[]).indexOf(wave) > (WAVE_IDS as readonly string[]).indexOf(id);
}

const FILE_KEYS = new Set(["schema", "waves", "buckets"]);
const WAVE_KEYS = new Set(["domain", "domains", "flips_with", "ops"]);

function assertSorted(where: string, ops: readonly string[]): void {
  const sorted = [...ops].sort();
  if (sorted.some((op, index) => op !== ops[index])) invalid(`${where}: ops must be sorted`);
}

/**
 * Validates an untrusted waves file against the route manifest: every op
 * exists, appears once across the waves and buckets, and each list is sorted
 * (so a change is a clean diff).
 */
export function parseWaves(value: unknown, manifest: RouteManifest): WavesFile {
  if (!isRecord(value) || value.schema !== WAVES_SCHEMA) return invalid(`schema: expected ${WAVES_SCHEMA}`);
  for (const key of Object.keys(value)) if (!FILE_KEYS.has(key)) invalid(`${key}: unknown key`);
  if (!isRecord(value.waves)) return invalid("waves: expected an object");
  const known = new Set(manifest.routes.map((route) => route.op));
  const seen = new Map<string, string>();
  const claim = (where: string, op: unknown): void => {
    if (typeof op !== "string" || !known.has(op)) invalid(`${where}: unknown op ${JSON.stringify(op)}`);
    const other = seen.get(op);
    if (other) invalid(`${where}: ${op} is already in ${other}`);
    seen.set(op, where);
  };
  const waves: Partial<Record<WaveId, Wave>> = {};
  for (const [id, entry] of Object.entries(value.waves)) {
    if (!(WAVE_IDS as readonly string[]).includes(id)) invalid(`waves.${id}: unknown wave`);
    if (!isRecord(entry) || typeof entry.domain !== "string" || !entry.domain || !Array.isArray(entry.ops)) {
      return invalid(`waves.${id}: expected { domain, ops }`);
    }
    for (const key of Object.keys(entry)) if (!WAVE_KEYS.has(key)) invalid(`waves.${id}.${key}: unknown key`);
    const domains = entry.domains ?? [entry.domain];
    if (
      !Array.isArray(domains) ||
      domains[0] !== entry.domain ||
      domains.some((domain) => typeof domain !== "string" || !domain) ||
      new Set(domains).size !== domains.length
    ) {
      invalid(`waves.${id}.domains: expected distinct schema names, starting with domain`);
    }
    const ops = entry.ops as unknown[];
    const flipsWith = entry.flips_with ?? null;
    if (typeof flipsWith === "string") {
      if (!isLaterWave(id, flipsWith)) invalid(`waves.${id}.flips_with: expected a later wave`);
    } else if (flipsWith !== null) {
      if (!isRecord(flipsWith) || Object.keys(flipsWith).length === 0) {
        invalid(`waves.${id}.flips_with: expected a later wave or a map of held ops to later waves`);
      }
      for (const [op, wave] of Object.entries(flipsWith)) {
        if (!ops.includes(op) || typeof wave !== "string" || !isLaterWave(id, wave)) {
          invalid(`waves.${id}.flips_with.${op}: expected an op of this wave and a later wave`);
        }
      }
    }
    for (const op of ops) claim(`waves.${id}`, op);
    assertSorted(`waves.${id}`, ops as string[]);
    waves[id as WaveId] = {
      domain: entry.domain as string,
      domains: domains as string[],
      ops: ops as string[],
      flips_with: flipsWith as Wave["flips_with"],
    };
  }
  const buckets: Record<string, Record<string, string>> = {};
  if (value.buckets !== undefined) {
    if (!isRecord(value.buckets)) return invalid("buckets: expected an object");
    for (const [name, entry] of Object.entries(value.buckets)) {
      if (!BUCKET_PATTERN.test(name)) invalid(`buckets.${name}: unknown bucket`);
      if (!isRecord(entry)) return invalid(`buckets.${name}: expected { op: reason }`);
      const ops = Object.keys(entry);
      for (const op of ops) {
        claim(`buckets.${name}`, op);
        const reason = entry[op];
        if (typeof reason !== "string" || !reason.trim()) invalid(`buckets.${name}: ${op} needs a reason`);
      }
      assertSorted(`buckets.${name}`, ops);
      buckets[name] = { ...(entry as Record<string, string>) };
    }
  }
  return { schema: WAVES_SCHEMA, waves, buckets };
}

/** The wave that ports an op, or null when no wave claims it (it may be in a bucket). */
export function waveOf(waves: WavesFile, op: string): WaveId | null {
  for (const id of WAVE_IDS) {
    if (waves.waves[id]?.ops.includes(op)) return id;
  }
  return null;
}

/**
 * The wave whose switch routes an op: its own wave, or the later wave it flips with (W6 flips with W7; W5 holds
 * POST /offer to W7, so its map names that op only).
 */
export function flipWaveOf(waves: WavesFile, op: string): WaveId | null {
  const id = waveOf(waves, op);
  if (id === null) return null;
  const flips = waves.waves[id]?.flips_with ?? null;
  if (flips === null) return id;
  return typeof flips === "string" ? flips : (flips[op] ?? id);
}

/** The bucket an op is in (`retire` or `stays-nest-until-…`), or null. */
export function bucketOf(waves: WavesFile, op: string): string | null {
  for (const [name, ops] of Object.entries(waves.buckets)) {
    if (Object.hasOwn(ops, op)) return name;
  }
  return null;
}
