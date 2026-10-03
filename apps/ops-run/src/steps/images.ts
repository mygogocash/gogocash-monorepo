/**
 * Shared implementation of `images-on` and `images-off`: set
 * `changeStreamPreAndPostImages.enabled` on every eligible collection of the
 * target database with one `collMod` per collection.
 *
 * Eligible means a regular collection. `system.*` collections, views and
 * time-series collections are skipped because the server refuses the option on
 * them (`InvalidOptions` on 8.0.28). Any other collection type halts the step:
 * a type this code has never seen is a reason to stop, not a reason to guess.
 */

import { listCollectionsRead } from "../commands.ts";
import type { Counts, DatabaseName, Step, StepContext, VerifyResult } from "../types.ts";

export interface ImagesChange {
  /** `<db>.<collection>`. */
  ns: string;
  /** The value apply sets, which is the step's target state. */
  enabled: boolean;
}

export interface ImagesPlan {
  /** Regular collections considered, after the system, view and time-series skips. */
  eligible: number;
  /** Eligible collections that already have pre- and post-images enabled. */
  enabled: number;
  /** Collections whose state differs from the target, sorted by `ns`. */
  changes: ImagesChange[];
}

interface CollectionState {
  name: string;
  enabled: boolean;
}

const SKIPPED_TYPES = new Set(["view", "timeseries"]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function compareNs(a: ImagesChange, b: ImagesChange): number {
  // Code-unit order, never locale order: the plan is hashed into the digest.
  if (a.ns < b.ns) return -1;
  if (a.ns > b.ns) return 1;
  return 0;
}

/**
 * The regular collections of one database and whether each has pre- and
 * post-images enabled, from one `listCollectionsRead()`. images-on and
 * images-off read the target with the defaults; images-coverage reads each
 * listed database, passing `listedDatabase(name)` and the bare name, which
 * error text uses for `<db>.<collection>`.
 */
export async function listEligibleCollections(
  ctx: StepContext,
  database: DatabaseName = "target",
  dbName: string = ctx.database,
): Promise<CollectionState[]> {
  const reply = await ctx.db.command(database, listCollectionsRead());
  const cursor = asRecord(reply.cursor);
  if (!cursor || !Array.isArray(cursor.firstBatch)) {
    throw new Error("listCollections returned no cursor; the images step halts.");
  }
  // `getMore` is outside the read allowlist. The server returns every
  // collection in the first batch when no batch size is set (156 collections
  // on 8.0.28 came back with cursor id 0), so a live cursor means something
  // unexpected and the step stops rather than plan from a partial list.
  if (String(cursor.id) !== "0") {
    throw new Error("listCollections returned more than one batch; the images step halts.");
  }

  const collections: CollectionState[] = [];
  for (const raw of cursor.firstBatch) {
    const entry = asRecord(raw);
    const name = entry?.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new Error("listCollections returned an entry without a name; the images step halts.");
    }
    if (name.startsWith("system.")) continue;
    const type = entry?.type;
    if (typeof type === "string" && SKIPPED_TYPES.has(type)) continue;
    if (type !== "collection") {
      throw new Error(
        `Collection ${dbName}.${name} has unsupported type ${JSON.stringify(type ?? null)}; the images step halts.`,
      );
    }
    const options = asRecord(entry?.options);
    const images = asRecord(options?.changeStreamPreAndPostImages);
    collections.push({ name, enabled: images?.enabled === true });
  }
  return collections;
}

function collectionName(ctx: StepContext, ns: string): string {
  const prefix = `${ctx.database}.`;
  if (!ns.startsWith(prefix) || ns.length === prefix.length) {
    throw new Error(`Planned namespace ${ns} is not in the target database ${ctx.database}.`);
  }
  return ns.slice(prefix.length);
}

export function createImagesStep(id: string, target: boolean): Step<ImagesPlan> {
  const state = target ? "on" : "off";
  return {
    id,
    version: 1,
    summary: `Turn changeStreamPreAndPostImages ${state} for every regular collection in the target database (one collMod each).`,

    async plan(ctx: StepContext): Promise<ImagesPlan> {
      const collections = await listEligibleCollections(ctx);
      const changes = collections
        .filter((collection) => collection.enabled !== target)
        .map((collection) => ({ ns: `${ctx.database}.${collection.name}`, enabled: target }))
        .sort(compareNs);
      return {
        eligible: collections.length,
        enabled: collections.filter((collection) => collection.enabled).length,
        changes,
      };
    },

    async apply(ctx: StepContext, plan: ImagesPlan): Promise<void> {
      // Sequential and fail-fast: a refused collMod stops the run, and the
      // re-plan then lists exactly the collections that still need it.
      for (const change of plan.changes) {
        await ctx.db.command("target", {
          collMod: collectionName(ctx, change.ns),
          changeStreamPreAndPostImages: { enabled: change.enabled },
        });
      }
    },

    async verify(ctx: StepContext, plan: ImagesPlan): Promise<VerifyResult> {
      const collections = await listEligibleCollections(ctx);
      const byNs = new Map(collections.map((c) => [`${ctx.database}.${c.name}`, c.enabled]));
      const reasons: string[] = [];
      for (const change of plan.changes) {
        if (!byNs.has(change.ns)) reasons.push(`${change.ns} no longer exists after apply.`);
      }
      for (const [ns, enabled] of [...byNs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (enabled !== target) reasons.push(`${ns} is not at changeStreamPreAndPostImages ${state}.`);
      }
      return { ok: reasons.length === 0, reasons };
    },

    counts(plan: ImagesPlan): Counts {
      return {
        collections_eligible: plan.eligible,
        collections_enabled: plan.enabled,
        collections_to_change: plan.changes.length,
      };
    },
  };
}
