// The forward run's owned-event sink for the stray-write detector (#3016 V5b).
//
// OwnedEventSink.record runs inside the applier's group transaction. This
// adapter turns that event into the detector's StrayEvent and MatchEcho and
// calls inspect, so a stray row commits or rolls back with the group. The
// document key's text is the key column toPg writes for the documentKey, the
// same text the capture trigger stores in sync.mirror_outbox.doc_id. The
// post-image, or a delete, is hashed with the paths hasher the ledger uses.
//
// The HMAC key is injected, at least 32 bytes, and copied into the hasher's
// KeyObject. It is never logged and never written here. One key serves the
// id HMAC and the paths hash; the two domains keep the MACs apart.
//
// A delete is hashed as a delete. Anything else needs the post-image. An
// update whose image the group did not keep cannot be matched exactly, so
// record throws event-invalid and the group halts rather than paging a
// guess. No field value is put on an error.

import { toPg } from "../../../../../packages/data-model/src/index.ts";
import type { TransformRegistry } from "../../apply/transform-registry.ts";
import type { OwnedEvent, OwnedEventSink } from "../../apply/ownership.ts";
import { applyForwardPauseSchema } from "../../apply/ownership.ts";
import type { AlertKind, AlertSink, Report } from "../../ops/types.ts";
import type { MirrorSpec } from "../enqueue-trigger.ts";
import { installEnqueueTriggers } from "../enqueue-trigger.ts";
import { applyMirrorWritesSchema, matchEcho } from "../echo/ledger.ts";
import { createPathsHasher, type EchoSource } from "../echo/paths-hash.ts";
import { applyReverseSchema } from "../schema.ts";
import type { SqlClient } from "../../sql/client.ts";
import { StrayError, type StrayEvent, type StrayMode } from "./classify.ts";
import { createStrayDetector, type StrayDetector } from "./detector.ts";
import { applyStrayWritesSchema } from "./schema.ts";

/** At least the 32 bytes the id hasher and the paths hasher both require. */
export const MIN_STRAY_KEY_BYTES = 32;

/**
 * Refuses to start: ownership is configured and the sink cannot be built.
 * The message names the rule only, never a key or a value.
 */
export class OwnershipConfigError extends Error {
  readonly code = "USAGE" as const;

  constructor(message: string) {
    super(message);
    this.name = "OwnershipConfigError";
  }
}

/**
 * `run` or `clear-halt` with ownership configured, and a table the sink or
 * the per-group read needs is missing. init applies them. No DDL here.
 */
export class OwnershipNotReady extends Error {
  readonly code = "NOT_INITIALISED" as const;

  constructor() {
    super("ownership tables are missing; run sync-bridge init as the schema owner");
    this.name = "OwnershipNotReady";
  }
}

/** The tables `run` reads and refuses without. init creates them. */
export const OWNERSHIP_TABLES = ["ownership", "forward_pause", "mirror_writes", "stray_writes"] as const;

export interface StrayForwardOptions {
  readonly mirrors: readonly MirrorSpec[];
  /** Each namespace's group paths, keyed by namespace then group. */
  readonly paths: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** At least 32 bytes. Injected. Copied by the hashers. Never logged. */
  readonly key: Uint8Array;
  readonly registry: TransformRegistry;
  readonly mode?: StrayMode;
  /** Where a committed page goes. Absent, the report line is the notice. */
  readonly alerts?: AlertSink;
  readonly report?: Report;
}

export interface StrayForward {
  readonly sink: OwnedEventSink;
  /** Pages committed stray rows. A throw leaves them unpaged for the next call. */
  page(sql: SqlClient): Promise<void>;
  readonly detector: StrayDetector;
}

/** True when `key` can build the sink. Does not read the bytes out. */
export function strayKeyAccepted(key: unknown): key is Uint8Array {
  return key instanceof Uint8Array && key.byteLength >= MIN_STRAY_KEY_BYTES;
}

/**
 * Creates the reverse tables the forward sink needs, the forward pause, and
 * V1's capture triggers. Idempotent. The schema owner runs it from `init`.
 * `run` does not call it.
 */
export async function installForwardOwnership(sql: SqlClient, mirrors: readonly MirrorSpec[]): Promise<void> {
  await applyReverseSchema(sql);
  await applyForwardPauseSchema(sql);
  await applyMirrorWritesSchema(sql);
  await applyStrayWritesSchema(sql);
  for (const mirror of mirrors) await installEnqueueTriggers(sql, mirror);
}

/** True when every table installForwardOwnership creates is present. A catalog read only. */
export async function ownershipTablesPresent(sql: SqlClient): Promise<boolean> {
  const { rows } = await sql.query<{ relname: string }>(
    `SELECT c.relname FROM pg_catalog.pg_class c
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'sync' AND c.relkind = 'r' AND c.relname = ANY ($1::text[])`,
    [OWNERSHIP_TABLES],
  );
  const found = new Set(rows.map((row) => row.relname));
  return OWNERSHIP_TABLES.every((name) => found.has(name));
}

const DEFAULT_ID = "id";

/** The key column's text, as the outbox's doc_id holds it. Never logged. */
function docIdOf(registry: TransformRegistry, spec: MirrorSpec, documentKey: Uint8Array): string {
  const resolved = registry.resolve(spec.ns);
  if (typeof resolved === "string") throw new StrayError("event-invalid", spec.ns);
  const column = spec.idColumn ?? DEFAULT_ID;
  const cell = toPg(resolved.model, documentKey).parent.cells[column];
  if (typeof cell !== "string") throw new StrayError("event-invalid", spec.ns);
  return cell;
}

function echoSource(event: OwnedEvent): EchoSource {
  if (event.op === "delete") return { kind: "delete" };
  if (event.postImage instanceof Uint8Array) return { kind: "post-image", bytes: event.postImage };
  throw new StrayError("event-invalid", event.ns);
}

/** One page kind per code the detector sends. The caller's AlertKind is that code. */
function pageKind(code: string): AlertKind {
  return code === "reverse.lost-write" ? "reverse.lost-write" : "reverse.stray-write";
}

export function createStrayForward(options: StrayForwardOptions): StrayForward {
  if (!strayKeyAccepted(options.key)) {
    throw new OwnershipConfigError("the stray HMAC key is missing or shorter than 32 bytes");
  }
  const namespaces = options.mirrors.map((mirror) => {
    const paths = options.paths[mirror.ns];
    if (paths === undefined) throw new StrayError("ns-unconfigured", mirror.ns);
    return { mirror, paths };
  });
  const alerts = options.alerts;
  const detector = createStrayDetector({
    namespaces,
    mode: options.mode ?? "per-group",
    idKey: options.key,
    report: options.report ?? (() => undefined),
    ...(alerts === undefined
      ? {}
      : {
          pager: {
            kind: "reverse.stray-write" as const,
            sink: {
              send: async (alert) => {
                await alerts.send({ kind: pageKind(alert.code), code: alert.code, ns: alert.ns });
              },
            },
          },
        }),
  });
  const hasher = createPathsHasher(options.key);
  const specByNs = new Map(options.mirrors.map((mirror) => [mirror.ns, mirror]));

  const sink: OwnedEventSink = {
    async record(tx, event) {
      const spec = specByNs.get(event.ns);
      if (spec === undefined) throw new StrayError("ns-unconfigured", event.ns);
      const docId = docIdOf(options.registry, spec, event.documentKey);
      const stray: StrayEvent = {
        ns: event.ns,
        docId,
        op: event.op,
        token: event.token,
        paths: event.paths,
      };
      const source = echoSource(event);
      await detector.inspect(tx, stray, async (group, paths) => {
        const hash = hasher.hash({ ns: event.ns, docId, group, paths }, source);
        return (await matchEcho(tx, { ns: event.ns, docId, group, hash })).matched;
      });
    },
  };

  return {
    sink,
    detector,
    page: async (sql) => {
      await detector.sendPages(sql);
    },
  };
}
