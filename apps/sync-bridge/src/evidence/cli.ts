// export-evidence (#3020 S4): writes the bridge's D4 exit evidence,
// bridge-metrics-<env>.json (d4-bridge-metrics/v1) and
// coverage-stream-<env>.json (d4-coverage/v1, source stream), into a
// directory for scripts/migration/d4-exit-status.mjs --evidence.
//
//   export-evidence --environment <preview|production> --out <dir>
//
// The targets are the bridge's own, from SYNC_BRIDGE_MONGO_URI and
// SYNC_BRIDGE_PG_URL through parseConfig (src/config.ts), with every guard
// the bridge applies. A connection string in argv is refused unechoed. The
// export reads only: one READ ONLY transaction on the bridge's store and
// listCollections on the source (./collect.ts). It runs beside a live bridge.
//
// Exit codes: 0 both files written; 2 usage or configuration refusal; 3 the
// store is RESEED_REQUIRED, and both files were still written, with one dead
// letter; 4 a connect, query, scan, export or write failure; 5 the store was
// never initialised. On 2, 4 and 5 nothing is written, except that a failure
// on a store that is not STREAMING removes the earlier bridge-metrics file:
// its zero dead letters no longer hold, and the tracker would read it for up
// to 24 h. Output is value-free: codes, counts, the environment and the fixed
// file names; never a connection string, the output path or an error message.

import { statSync } from "node:fs";

import { ConfigError, parseConfig, type BridgeConfig, type Environment } from "../config.ts";
import { SqlError, type SqlClient } from "../sql/client.ts";
import { collectBridgeCounts, countNamespacesWithoutImages, type CollectionLister } from "./collect.ts";
import {
  buildBridgeMetrics,
  buildCoverage,
  countSkippedNamespaces,
  EvidenceError,
  evidenceFileName,
} from "./records.ts";
import { removeEvidenceFile, writeEvidenceFiles } from "./write.ts";

export const EXPORT_EXIT = {
  OK: 0,
  /** Usage or configuration refusal; nothing connected, nothing written. */
  USAGE: 2,
  /** The store is RESEED_REQUIRED; both files written, with one dead letter. */
  RESEED_REQUIRED: 3,
  /**
   * A connect, query, scan, export or write failure; nothing written, and on
   * a store that is not STREAMING the earlier bridge-metrics file removed.
   */
  FAILED: 4,
  /** The store was never initialised; nothing written. */
  NOT_INITIALISED: 5,
} as const;

export interface EvidencePorts {
  /** The bridge's store. */
  readonly sql: SqlClient;
  /** The source database the bridge streams. */
  readonly db: CollectionLister;
  close(): Promise<void>;
}

export interface Writer {
  write(chunk: string): unknown;
}

export interface ExportDeps {
  /**
   * Read for SYNC_BRIDGE_MONGO_URI, SYNC_BRIDGE_PG_URL and
   * NODE_TLS_REJECT_UNAUTHORIZED only. Pass the real process environment.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  now(): Date;
  connect(config: BridgeConfig): Promise<EvidencePorts>;
}

const USAGE_TEXT =
  "usage: export-evidence --environment <preview|production> --out <dir> " +
  "(connection strings come from SYNC_BRIDGE_MONGO_URI and SYNC_BRIDGE_PG_URL only)";
const CONNECTION_STRING = /[a-z][a-z0-9+.-]*:\/\//i;
const FLAGS = ["--environment", "--out"] as const;
const ENVIRONMENTS: readonly string[] = ["preview", "production"];
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const ERRNO = /^E[A-Z0-9]{1,31}$/;
const SQL_STATE = /^[0-9A-Z]{5}$/;

class UsageError extends Error {
  readonly code: "USAGE" | "OUT_DIR_INVALID";

  constructor(code: "USAGE" | "OUT_DIR_INVALID", message: string) {
    super(message);
    this.name = "UsageError";
    this.code = code;
  }
}

function parseArgs(argv: readonly string[]): { environment: Environment; out: string } {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (!(FLAGS as readonly string[]).includes(flag)) {
      throw new UsageError("USAGE", `unexpected argument (not echoed). ${USAGE_TEXT}`);
    }
    let value: string | undefined = eq === -1 ? undefined : arg.slice(eq + 1);
    if (value === undefined) {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        index += 1;
      }
    }
    // The flag is one of FLAGS, so it is safe to print.
    if (value === undefined || value === "") throw new UsageError("USAGE", `${flag} needs a value`);
    if (values.has(flag)) throw new UsageError("USAGE", `${flag} was given more than once`);
    values.set(flag, value);
  }
  const environment = values.get("--environment");
  const out = values.get("--out");
  if (environment === undefined || out === undefined) throw new UsageError("USAGE", USAGE_TEXT);
  if (!ENVIRONMENTS.includes(environment)) {
    throw new UsageError("USAGE", "--environment must be preview or production (value not echoed)");
  }
  let directory = false;
  try {
    directory = statSync(out).isDirectory();
  } catch {
    directory = false;
  }
  if (!directory) throw new UsageError("OUT_DIR_INVALID", "--out must name an existing directory (path not echoed)");
  return { environment: environment as Environment, out };
}

/** What may be printed of a thrown value: a fixed code, a SQLSTATE, an errno code or a class name. */
function describe(error: unknown): string {
  if (error instanceof SqlError) {
    return error.sqlState !== null && SQL_STATE.test(error.sqlState) ? `sql-error ${error.sqlState}` : "sql-error";
  }
  if (error instanceof EvidenceError) return error.code;
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string" && ERRNO.test(code)) return code;
  const name = error instanceof Error ? error.name : undefined;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "non-Error";
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

export async function exportEvidenceMain(argv: readonly string[], deps: ExportDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`export-evidence: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`export-evidence: ${line}\n`);

  // Before anything else, so no other message can quote it.
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    err(
      "USAGE: a connection string was passed as an argument (not echoed); " +
        "the targets come from SYNC_BRIDGE_MONGO_URI and SYNC_BRIDGE_PG_URL only",
    );
    return EXPORT_EXIT.USAGE;
  }
  let args: { environment: Environment; out: string };
  let config: BridgeConfig;
  try {
    args = parseArgs(argv);
    // The bridge's own targets and guards; `run` takes no flags.
    config = parseConfig(["run"], deps.env);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ConfigError) {
      // Both messages are value-free by construction.
      err(`${error.code}: ${error.message}`);
      return EXPORT_EXIT.USAGE;
    }
    throw error;
  }

  let ports: EvidencePorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`connect-failed (${describe(error)})`);
    return EXPORT_EXIT.FAILED;
  }

  try {
    let counts: Awaited<ReturnType<typeof collectBridgeCounts>>;
    try {
      counts = await collectBridgeCounts(ports.sql);
    } catch (error) {
      err(`query-failed (${describe(error)})`);
      return EXPORT_EXIT.FAILED;
    }
    if (counts === null) {
      err("not initialised: the bridge's store has no checkpoint; nothing was written");
      return EXPORT_EXIT.NOT_INITIALISED;
    }
    const metricsName = evidenceFileName("bridgeMetrics", args.environment);
    const coverageName = evidenceFileName("coverage", args.environment);
    const state = counts.state;
    /**
     * Reports a failure after the state is known. A store that is not
     * STREAMING has at least one dead letter, so an earlier export (which may
     * say zero) must not outlive the failed one.
     */
    const failed = async (line: string): Promise<number> => {
      err(line);
      if (state !== "STREAMING") {
        try {
          if (await removeEvidenceFile(args.out, metricsName)) {
            err(`the store is ${state}: removed the earlier ${metricsName}, so the tracker finds no export`);
          }
        } catch (error) {
          err(`the store is ${state}: removing the earlier ${metricsName} failed (${describe(error)}); delete it by hand`);
        }
      }
      return EXPORT_EXIT.FAILED;
    };

    let namespacesWithoutImages: number;
    try {
      namespacesWithoutImages = await countNamespacesWithoutImages(ports.db);
    } catch (error) {
      return await failed(`scan-failed (${describe(error)})`);
    }

    let metrics: ReturnType<typeof buildBridgeMetrics>;
    let coverage: ReturnType<typeof buildCoverage>;
    try {
      metrics = buildBridgeMetrics({
        environment: args.environment,
        exportedAt: deps.now(),
        deadLetters: counts.deadLetters,
        namespacesWithoutImages,
        unresolvedUnmappedEvents: counts.unresolvedUnmappedEvents,
      });
      coverage = buildCoverage({ environment: args.environment, counts: counts.streamCounts });
    } catch (error) {
      return await failed(`export-failed (${describe(error)})`);
    }
    try {
      await writeEvidenceFiles(args.out, [
        { name: metricsName, record: metrics },
        { name: coverageName, record: coverage },
      ]);
    } catch (error) {
      return await failed(`write-failed (${describe(error)})`);
    }

    const skipped = countSkippedNamespaces(counts.streamCounts);
    out(
      `wrote ${metricsName}: state ${counts.state}, dead_letters ${metrics.dead_letters}, ` +
        `namespaces_without_images ${metrics.namespaces_without_images}, ` +
        `unresolved_unmapped_events ${metrics.unresolved_unmapped_events}`,
    );
    out(
      `wrote ${coverageName}: ${plural(coverage.collections.length, "collection")}, ` +
        `${plural(skipped, "namespace")} skipped (a name the tracker cannot print)`,
    );
    if (state === "RESEED_REQUIRED") {
      // Written anyway, so the tracker reads one dead letter rather than an
      // earlier export from before the resume point was lost.
      err("the checkpoint store is RESEED_REQUIRED; re-seed from a fresh archive (plan §7.3)");
      return EXPORT_EXIT.RESEED_REQUIRED;
    }
    return EXPORT_EXIT.OK;
  } finally {
    try {
      await ports.close();
    } catch {
      // The export's outcome is already decided; a failed close adds nothing to it.
    }
  }
}
