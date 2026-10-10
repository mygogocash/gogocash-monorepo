import type { RouteManifest } from "./manifest.ts";

/**
 * waves.json (migration program §6, "Wave phases P3–P9"): which ops move
 * from Nest to Workers together. A wave is a transaction cluster, decided by
 * the Postgres domain its tables belong to (packages/db/ddl/domains.json),
 * never by module alone. owners.json flips a wave's ops; this file says
 * which ops those are.
 */
export const WAVES_SCHEMA = "gogocash.api-waves.v1";

export const WAVE_IDS = ["W1", "W2", "W3", "W4", "W5", "W6", "W7"] as const;
export type WaveId = (typeof WAVE_IDS)[number];

export interface Wave {
  /** The Postgres schema (domain) the wave's tables live in. */
  readonly domain: string;
  /** Ops as packages/api-contract names them, sorted. */
  readonly ops: readonly string[];
}

export interface WavesFile {
  readonly schema: typeof WAVES_SCHEMA;
  readonly waves: Readonly<Partial<Record<WaveId, Wave>>>;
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

/**
 * Validates an untrusted waves file against the route manifest: every op
 * exists, appears once, and the list is sorted (so a change is a clean diff).
 */
export function parseWaves(value: unknown, manifest: RouteManifest): WavesFile {
  if (!isRecord(value) || value.schema !== WAVES_SCHEMA) return invalid(`schema: expected ${WAVES_SCHEMA}`);
  if (!isRecord(value.waves)) return invalid("waves: expected an object");
  const known = new Set(manifest.routes.map((route) => route.op));
  const seen = new Map<string, string>();
  const waves: Partial<Record<WaveId, Wave>> = {};
  for (const [id, entry] of Object.entries(value.waves)) {
    if (!(WAVE_IDS as readonly string[]).includes(id)) invalid(`waves.${id}: unknown wave`);
    if (!isRecord(entry) || typeof entry.domain !== "string" || !entry.domain || !Array.isArray(entry.ops)) {
      invalid(`waves.${id}: expected { domain, ops }`);
    }
    const ops = entry.ops as unknown[];
    for (const op of ops) {
      if (typeof op !== "string" || !known.has(op)) invalid(`waves.${id}: unknown op ${JSON.stringify(op)}`);
      const other = seen.get(op);
      if (other) invalid(`waves.${id}: ${op} is already in ${other}`);
      seen.set(op, id);
    }
    const sorted = [...(ops as string[])].sort();
    if (sorted.some((op, index) => op !== ops[index])) invalid(`waves.${id}: ops must be sorted`);
    waves[id as WaveId] = { domain: entry.domain as string, ops: ops as string[] };
  }
  return { schema: WAVES_SCHEMA, waves };
}

/** The wave an op moves in, or null when no wave claims it yet. */
export function waveOf(waves: WavesFile, op: string): WaveId | null {
  for (const id of WAVE_IDS) {
    if (waves.waves[id]?.ops.includes(op)) return id;
  }
  return null;
}
