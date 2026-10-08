// Disposition overlay (#3026): plan §3 collection dispositions the code
// scanner cannot decide (exclude-ephemeral for issued, pending state). The
// overlay is applied when building code contracts and when generating the
// D1 draft, so every consumer of the committed contracts sees the same
// decision. Path dispositions are not overlaid here; those wait on D0 / the
// disposition register (#3027).

import type { Contract, Disposition } from "./contract.ts";

export interface DispositionOverlay {
  readonly version: 1;
  /** Collection name → decided collection_disposition. */
  readonly collections: Readonly<Record<string, Disposition>>;
}

export class DispositionOverlayError extends Error {
  readonly code: "OVERLAY_INVALID";
  constructor(detail: string) {
    super(`OVERLAY_INVALID ${detail}`);
    this.name = "DispositionOverlayError";
    this.code = "OVERLAY_INVALID";
  }
}

const DISPOSITIONS = new Set<Disposition>([
  "migrate",
  "migrate-as-fidelity",
  "exclude-ephemeral",
  "unknown",
]);

/** Validates disposition-overlay.json; keys starting with `_` are notes. */
export function parseDispositionOverlay(value: unknown): DispositionOverlay {
  const fail = (detail: string): never => {
    throw new DispositionOverlayError(detail);
  };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("root is not an object");
  }
  const doc = value as Record<string, unknown>;
  for (const key of Object.keys(doc)) {
    if (!key.startsWith("_") && !["version", "collections"].includes(key)) {
      fail(`unknown key ${key}`);
    }
  }
  if (doc.version !== 1) fail("version must be 1");
  if (
    typeof doc.collections !== "object" ||
    doc.collections === null ||
    Array.isArray(doc.collections)
  ) {
    fail("collections must map collection names to dispositions");
  }
  const collections: Record<string, Disposition> = {};
  for (const [name, disposition] of Object.entries(
    doc.collections as Record<string, unknown>,
  )) {
    if (name.length === 0) fail("empty collection name");
    if (typeof disposition !== "string" || !DISPOSITIONS.has(disposition as Disposition)) {
      fail(`collection ${name}: disposition must be a contract disposition`);
    }
    collections[name] = disposition as Disposition;
  }
  return { version: 1, collections };
}

/**
 * Returns a new contract list with overlay dispositions applied. A collection
 * the overlay does not name is unchanged. The overlay never invents a
 * collection.
 */
export function applyDispositionOverlay<T extends Contract>(
  contracts: readonly T[],
  overlay: DispositionOverlay,
): T[] {
  return contracts.map((contract) => {
    const disposition = overlay.collections[contract.namespace.collection];
    if (disposition === undefined) return contract;
    if (contract.collection_disposition === disposition) return contract;
    return { ...contract, collection_disposition: disposition };
  });
}

/** Collection names the overlay decides that no contract covers. */
export function staleOverlayCollections(
  overlay: DispositionOverlay,
  collections: ReadonlySet<string>,
): string[] {
  return Object.keys(overlay.collections)
    .filter((name) => !collections.has(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
