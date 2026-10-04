// `migration-loader verify` (#3022): the D3 verify suite over a loaded
// target, then <out>/verify-report.json. Exit 0 when every gating check
// passed (the media report is non-gating and never changes the exit code),
// 1 when one failed (the report says which) or the verify could not finish,
// 2 for a refused invocation or input: nothing read, nothing connected,
// nothing written.
//
// It takes the load command's flags, with the same values the load used
// (the archive, --expect-db, the register, the HMAC key file and --scope
// decide what the load wrote), plus --load-report <file> and, optionally:
//   - --frozen-counts <file>: a value-free {ns: count} of the archive's raw
//     documents, for example a mongod restored from the same archive without
//     --oplogReplay, which the frozen-counts check compares;
//   - --previous-verify <file>: the previous rehearsal's verify-report.json,
//     whose media counts the media report must not exceed.
// The order is the load command's: arguments, the archive rule and --out,
// the inputs, the load report and the optional files, then for --check-args
// a one-line OK and nothing else.

import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  archiveStream,
  openPort,
  parseCommonArgs,
  prepareOut,
  preflight,
  UsageError,
  writeOutput,
  type ArgsDeps,
} from "./args.ts";
import { InputError, loadInputs } from "./inputs.ts";
import { EXIT, type Io } from "./io.ts";
import type { LoadReport } from "./load.ts";
import { asPortError } from "./ports/types.ts";
import { parseFrozenCounts, type FrozenCounts } from "./verify-frozen.ts";
import { previousMedia, type PreviousMedia } from "./verify-media.ts";
import { verifyLoad, type VerifyReport } from "./verify.ts";

export const REPORT_FILE = "verify-report.json";
const LOAD_REPORT_FLAG = "--load-report";
const FROZEN_COUNTS_FLAG = "--frozen-counts";
const PREVIOUS_VERIFY_FLAG = "--previous-verify";

const USAGE =
  "usage: migration-loader verify --archive <path|-> --expect-db <db> --target pglite|psql " +
  "--load-report <file> --out <dir> [--archive-key <key>] [--pglite-dir <dir>] [--psql <binary>] " +
  "[--register <file>] [--register-status signed|any] [--hmac-key-file <file>] " +
  "[--scope all|present] [--frozen-counts <file>] [--previous-verify <file>] [--check-args]";

export interface VerifyCommandDeps extends ArgsDeps {
  /** Where the spool's private directory is made; default the OS temp directory. */
  readonly spoolDir?: string;
}

/** The load report, checked for the fields verify reads. */
function readLoadReport(path: string): LoadReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new UsageError("load-report-unreadable", LOAD_REPORT_FLAG);
  }
  const report = parsed as Partial<LoadReport> | null;
  const valid =
    typeof report === "object" &&
    report !== null &&
    report.version === 1 &&
    report.relation === "v1" &&
    Array.isArray(report.namespaces) &&
    report.namespaces.every(
      (entry) =>
        typeof entry?.ns === "string" &&
        typeof entry.kind === "string" &&
        Number.isSafeInteger(entry.archive_documents),
    );
  if (!valid) throw new UsageError("load-report-invalid", LOAD_REPORT_FLAG);
  return report as LoadReport;
}

/** The --frozen-counts file: reportable namespaces to non-negative integer counts. */
function readFrozenCounts(path: string): FrozenCounts {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new UsageError("frozen-counts-unreadable", FROZEN_COUNTS_FLAG);
  }
  const counts = parseFrozenCounts(text);
  if (counts === null) throw new UsageError("frozen-counts-invalid", FROZEN_COUNTS_FLAG);
  return counts;
}

/** A previous verify-report.json, as the media counts it carries. */
function readPreviousVerify(path: string): PreviousMedia {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new UsageError("previous-verify-unreadable", PREVIOUS_VERIFY_FLAG);
  }
  const previous = previousMedia(parsed);
  if (previous === null) throw new UsageError("previous-verify-invalid", PREVIOUS_VERIFY_FLAG);
  return previous;
}

function summary(report: VerifyReport): string {
  const result = (id: string) => report.checks.find((check) => check.id === id)?.result ?? "missing";
  const skipped = report.checks.filter((check) => check.result === "SKIPPED").length;
  return (
    `verify: ${report.result} (I1 ${result("I1")}, I2 ${result("I2")}, I3 ${result("I3")}, I6 ${result("I6")}, I7 ${result("I7")}, ` +
    `orphans ${result("orphans")}, anomalies ${result("anomalies")}, frozen-counts ${result("frozen-counts")}; ` +
    `media ${result("media")} (non-gating); ` +
    `${skipped} SKIPPED; ${report.documents} documents, ${report.checked} checked) ` +
    `in ${Math.round(report.timings.t_verify_ms)} ms`
  );
}

export async function run(
  argv: readonly string[],
  io: Io,
  deps: VerifyCommandDeps = {},
): Promise<number> {
  let parsed;
  try {
    parsed = parseCommonArgs(argv, [LOAD_REPORT_FLAG, FROZEN_COUNTS_FLAG, PREVIOUS_VERIFY_FLAG]);
    if (parsed.rest[LOAD_REPORT_FLAG] === undefined) {
      throw new UsageError("flag-required", LOAD_REPORT_FLAG);
    }
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`verify: ${error.message}`);
    io.err(USAGE);
    return EXIT.USAGE;
  }
  const { common } = parsed;
  try {
    preflight(common, deps);
    const inputs = loadInputs({
      registerStatus: common.registerStatus,
      ...(common.register === null ? {} : { registerFile: common.register }),
      ...(common.hmacKeyFile === null ? {} : { hmacKeyFile: common.hmacKeyFile }),
    });
    const loadReport = readLoadReport(parsed.rest[LOAD_REPORT_FLAG]!);
    const frozenFile = parsed.rest[FROZEN_COUNTS_FLAG];
    const frozenCounts = frozenFile === undefined ? undefined : readFrozenCounts(frozenFile);
    const previousFile = parsed.rest[PREVIOUS_VERIFY_FLAG];
    const previous = previousFile === undefined ? undefined : readPreviousVerify(previousFile);
    if (common.checkArgs) {
      io.out("verify: arguments ok");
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
    let report: VerifyReport;
    try {
      report = await verifyLoad({
        archive: archiveStream(common.archive),
        port,
        contracts: inputs.contracts,
        domains: inputs.domains,
        register: inputs.register,
        ...(inputs.hmacKey === undefined ? {} : { hmacKey: inputs.hmacKey }),
        expectDb: common.expectDb,
        spoolDir: deps.spoolDir ?? tmpdir(),
        // A fresh key per run: the report's HMAC ids join nothing outside it.
        runKey: new Uint8Array(randomBytes(32)),
        loadReport,
        scope: common.scope,
        ...(frozenCounts === undefined ? {} : { frozenCounts }),
        ...(previous === undefined ? {} : { previousMedia: previous }),
      });
    } finally {
      await port.close();
    }
    const path = writeOutput(out, REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, deps);
    io.out(summary(report));
    io.out(`verify: wrote ${path}`);
    return report.result === "PASS" ? EXIT.PASS : EXIT.FAIL;
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof InputError ||
      (error instanceof Error && (error.name === "OutRefusal" || error.name === "ArchiveAgeError"))
    ) {
      io.err(`verify: ${error.message}`);
      return EXIT.USAGE;
    }
    const port = asPortError(error);
    if (port !== null) {
      // The code and SQLSTATE only: a port's message is not echoed.
      io.err(`verify: ${port.code}${port.sqlstate === null ? "" : ` (SQLSTATE ${port.sqlstate})`}`);
      return port.code === "connection-env" ? EXIT.USAGE : EXIT.FAIL;
    }
    if (
      error instanceof Error &&
      ["VerifyError", "ReadRowsError", "CatalogError", "KeyError", "ArchiveError", "TargetPlanError"].includes(
        error.name,
      )
    ) {
      // These messages hold a code and schema names (a table, a column), never a value.
      const code = (error as { code?: unknown }).code;
      io.err(`verify: ${error.name} ${typeof code === "string" ? code : "unknown"}`);
      return EXIT.FAIL;
    }
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^E[A-Z]+$/.test(code)) {
      io.err(`verify: cannot read or write (${code})`);
      return EXIT.FAIL;
    }
    io.err("verify: unexpected failure");
    return EXIT.FAIL;
  }
}
