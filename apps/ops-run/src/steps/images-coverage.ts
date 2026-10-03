/**
 * Plan §7 coverage check (#3012): a read-only proof that every regular
 * collection in every non-system database has
 * `changeStreamPreAndPostImages.enabled: true`.
 *
 * `images-on` sets the option, but only in the database OPS_RUN_MONGO_URI
 * names. Plan I1 counts every non-system database, and the §7 exit needs zero
 * namespaces without images, so this check reads them all. It sends
 * `listDatabases` (names only, every database rather than only the ones the
 * connected user is authorized for) on admin, skips admin, local and config,
 * and then sends one `listCollectionsRead()` per remaining database through
 * `listed:<name>`, the handle on which the guard allows that one command and
 * nothing else. Each listing applies the images steps' own rules: `system.*`,
 * views and time-series collections are skipped because the server refuses
 * the option on them, any other unknown type halts the check, and a second
 * cursor batch halts it.
 *
 * The report holds database names, collection names and counts, never a
 * document value. It PASSes when the target database is among the listed
 * databases and no listed database has a regular collection without images.
 */

import { listedDatabase } from "../commands.ts";
import type { CheckContext, CheckStep, CheckVerdict, Counts } from "../types.ts";
import { listEligibleCollections } from "./images.ts";

const STEP_ID = "images-coverage";
/** Each has its own handle and rules, and none holds application collections. */
const SERVER_DATABASES: ReadonlySet<string> = new Set(["admin", "local", "config"]);
const MULTI_DATABASE_NOTE = "images-on changes only the database in OPS_RUN_MONGO_URI; run it once per database.";

export interface ImagesCoverageDatabase {
  name: string;
  /** Regular collections, after the system, view and time-series skips. */
  eligible: number;
  /** Eligible collections with pre- and post-images enabled. */
  enabled: number;
  /** Eligible collections without them, by collection name, in code-unit order. */
  without_images: string[];
}

export interface ImagesCoverageReport {
  /** The database OPS_RUN_MONGO_URI names. */
  target: string;
  /** False when listDatabases does not return the target, so the check cannot vouch for it. */
  target_listed: boolean;
  /** Every non-system database listDatabases returned, in code-unit order of name. */
  databases: ImagesCoverageDatabase[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Code-unit order, never locale order: the report is hashed into the digest. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** The non-system database names listDatabases returned, sorted. Halts on a reply it cannot read. */
function listedNames(reply: Record<string, unknown>): string[] {
  const databases = reply.databases;
  if (!Array.isArray(databases)) {
    throw new Error(`listDatabases returned no databases array; the ${STEP_ID} check halts.`);
  }
  const names = new Set<string>();
  for (const raw of databases) {
    const name = asRecord(raw)?.name;
    if (typeof name !== "string" || name === "") {
      throw new Error(`listDatabases returned an entry without a name; the ${STEP_ID} check halts.`);
    }
    if (!SERVER_DATABASES.has(name)) names.add(name);
  }
  return [...names].sort(compareCodeUnits);
}

export const imagesCoverage: CheckStep<ImagesCoverageReport> = {
  kind: "check",
  id: STEP_ID,
  version: 1,
  summary:
    "Plan §7 check, read-only: changeStreamPreAndPostImages is enabled on every regular collection in every non-system database (listDatabases, then one listCollections per database).",

  async plan(ctx: CheckContext): Promise<ImagesCoverageReport> {
    const names = listedNames(
      await ctx.db.command("admin", { listDatabases: 1, nameOnly: true, authorizedDatabases: false }),
    );
    // Every name is validated before the first listCollections, so a name the
    // guard would refuse halts the check without a partial report.
    const handles = names.map((name) => ({ name, handle: listedDatabase(name) }));

    const databases: ImagesCoverageDatabase[] = [];
    for (const { name, handle } of handles) {
      const collections = await listEligibleCollections(ctx, handle, name);
      databases.push({
        name,
        eligible: collections.length,
        enabled: collections.filter((collection) => collection.enabled).length,
        without_images: collections
          .filter((collection) => !collection.enabled)
          .map((collection) => collection.name)
          .sort(compareCodeUnits),
      });
    }
    return { target: ctx.database, target_listed: names.includes(ctx.database), databases };
  },

  evaluate(report: ImagesCoverageReport): CheckVerdict {
    const reasons: string[] = [];
    for (const database of report.databases) {
      for (const collection of database.without_images) {
        reasons.push(`${database.name}.${collection} does not have changeStreamPreAndPostImages enabled.`);
      }
    }
    if (!report.target_listed) reasons.push(`target database ${report.target} is not listed by listDatabases.`);
    const notes = report.databases.length > 1 ? [MULTI_DATABASE_NOTE] : [];
    return { ok: report.target_listed && reasons.length === 0, reasons, notes };
  },

  counts(report: ImagesCoverageReport): Counts {
    return {
      databases_checked: report.databases.length,
      collections_eligible: report.databases.reduce((sum, database) => sum + database.eligible, 0),
      collections_without_images: report.databases.reduce((sum, database) => sum + database.without_images.length, 0),
    };
  },
};
