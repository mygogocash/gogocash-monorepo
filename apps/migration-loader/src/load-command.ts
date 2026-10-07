// `migration-loader load` (#3022): the archive into an empty target, then
// <out>/load-report.json. Exit 0 PASS, 1 FAIL (the report says why), 2 a
// refused invocation or input (nothing read, nothing connected, nothing
// written) or a target that already holds a planned table.
//
// Order: arguments, the archive rule and --out (preflight), the inputs (the
// register's status, the HMAC key file's mode and length), then for
// --check-args a one-line OK and nothing else. A run then creates --out,
// opens the port, loads, and writes the report.

import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";

import { archiveStampFromKey } from "../../../scripts/migration/lib/archive-age.mjs";
import { archiveStream, openPort, parseCommonArgs, prepareOut, preflight, UsageError, writeOutput, type ArgsDeps } from "./args.ts";
import { InputError, loadInputs } from "./inputs.ts";
import { EXIT, type Io } from "./io.ts";
import { loadArchive, LoaderUsageError, type LoadReport } from "./load.ts";
import { asPortError } from "./ports/types.ts";

export const REPORT_FILE = "load-report.json";

const DEFER_UNIQUES = "--defer-uniques";

const USAGE =
  "usage: migration-loader load --archive <path|-> --expect-db <db> --target pglite|psql --out <dir> " +
  "[--archive-key <key>] [--pglite-dir <dir>] [--psql <binary>] [--register <file>] " +
  "[--register-status signed|any] [--hmac-key-file <file>] [--scope all|present] [--defer-uniques] [--check-args]";

export interface LoadCommandDeps extends ArgsDeps {
  /** Where the spool's private directory is made; default the OS temp directory. */
  readonly spoolDir?: string;
}

function summary(report: LoadReport): string {
  const loaded = report.namespaces.reduce(
    (total, ns) => total + Object.values(ns.rows).reduce((sum, rows) => sum + rows, 0),
    0,
  );
  const documents = report.namespaces.reduce((total, ns) => total + ns.archive_documents, 0);
  const failed = report.constraints.filter((constraint) => constraint.result === "FAIL").length;
  const head = `load: ${report.result} (${report.namespaces.length} namespaces, ${documents} documents, ${loaded} rows, ${failed} failed constraints)`;
  if (report.failure === null) return head;
  const { code, ns, table, sqlstate } = report.failure;
  return `${head}; first failure ${code}${ns === null ? "" : ` in ${ns}`}${table === null ? "" : ` at ${table}`}${sqlstate === null ? "" : ` (SQLSTATE ${sqlstate})`}`;
}

export async function run(argv: readonly string[], io: Io, deps: LoadCommandDeps = {}): Promise<number> {
  let common;
  let deferUniques = false;
  try {
    const parsed = parseCommonArgs(argv, [], [DEFER_UNIQUES]);
    common = parsed.common;
    deferUniques = parsed.switches[DEFER_UNIQUES] === true;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`load: ${error.message}`);
    io.err(USAGE);
    return EXIT.USAGE;
  }
  try {
    preflight(common, deps);
    const inputs = loadInputs({
      registerStatus: common.registerStatus,
      ...(common.register === null ? {} : { registerFile: common.register }),
      ...(common.hmacKeyFile === null ? {} : { hmacKeyFile: common.hmacKeyFile }),
    });
    if (common.checkArgs) {
      io.out("load: arguments ok");
      return EXIT.PASS;
    }
    if (common.archive !== "-") {
      let isFile = false;
      try {
        isFile = statSync(common.archive).isFile();
      } catch {
        isFile = false;
      }
      if (!isFile) throw new UsageError("archive-missing", "--archive");
    }
    const out = prepareOut(common.out, deps);
    const port = await openPort(common);
    let report: LoadReport;
    try {
      report = await loadArchive({
        archive: archiveStream(common.archive),
        port,
        contracts: inputs.contracts,
        domains: inputs.domains,
        register: inputs.register,
        ...(inputs.hmacKey === undefined ? {} : { hmacKey: inputs.hmacKey }),
        expectDb: common.expectDb,
        spoolDir: deps.spoolDir ?? tmpdir(),
        runKey: new Uint8Array(randomBytes(32)),
        scope: common.scope,
        // Sets T0 when the archive has no oplog (plan §6.1).
        ...(common.archiveKey === null ? {} : { archiveTime: archiveStampFromKey(common.archiveKey) }),
        ...(deferUniques ? { deferUniques: true } : {}),
      });
    } finally {
      await port.close();
    }
    const path = writeOutput(out, REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, deps);
    io.out(summary(report));
    io.out(`load: wrote ${path}`);
    return report.result === "PASS" ? EXIT.PASS : EXIT.FAIL;
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof InputError ||
      error instanceof LoaderUsageError ||
      (error instanceof Error && (error.name === "OutRefusal" || error.name === "ArchiveAgeError"))
    ) {
      // Fixed codes; ArchiveAgeError names step ids and UTC times, never the key.
      io.err(`load: ${error.message}`);
      return EXIT.USAGE;
    }
    const port = asPortError(error);
    if (port !== null) {
      // The code and SQLSTATE only: a port's message is not echoed.
      io.err(`load: ${port.code}${port.sqlstate === null ? "" : ` (SQLSTATE ${port.sqlstate})`}`);
      return port.code === "connection-env" ? EXIT.USAGE : EXIT.FAIL;
    }
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^E[A-Z]+$/.test(code)) {
      io.err(`load: cannot read or write (${code})`);
      return EXIT.FAIL;
    }
    io.err(`load: unexpected failure (${error instanceof Error ? error.name : "non-Error"})`);
    return EXIT.FAIL;
  }
}
