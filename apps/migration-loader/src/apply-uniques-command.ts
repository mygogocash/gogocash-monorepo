// `migration-loader apply-uniques` (#3014 Q4): builds unique post-load steps
// the load skipped as deferred-empty-oplog, after status --wait-past. It
// re-plans from the archive prelude and execs only those unique steps.

import { readFileSync, statSync } from "node:fs";

import { archiveSource, readArchive, type Prelude } from "../../../packages/data-model/src/archive/index.ts";
import { archiveStream, openPort, parseCommonArgs, prepareOut, preflight, UsageError, writeOutput, type ArgsDeps } from "./args.ts";
import { InputError, loadInputs } from "./inputs.ts";
import { EXIT, type Io } from "./io.ts";
import type { ConstraintReport, LoadFailure, LoadReport } from "./load.ts";
import { asPortError } from "./ports/types.ts";
import { planTarget } from "./target.ts";

export const REPORT_FILE = "apply-uniques-report.json";
const LOAD_REPORT_FLAG = "--load-report";

const USAGE =
  "usage: migration-loader apply-uniques --archive <path|-> --expect-db <db> --target pglite|psql " +
  "--load-report <file> --out <dir> [--archive-key <key>] [--pglite-dir <dir>] [--psql <binary>] " +
  "[--register <file>] [--register-status signed|any] [--hmac-key-file <file>] " +
  "[--scope all|present] [--check-args]";

export interface ApplyUniquesCommandDeps extends ArgsDeps {
  readonly spoolDir?: string;
}

export interface ApplyUniquesReport {
  readonly version: 1;
  readonly result: "PASS" | "FAIL";
  readonly constraints: readonly ConstraintReport[];
  readonly failure: LoadFailure | null;
}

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
    Array.isArray(report.constraints);
  if (!valid) throw new UsageError("load-report-invalid", LOAD_REPORT_FLAG);
  return report as LoadReport;
}

function summary(report: ApplyUniquesReport): string {
  const applied = report.constraints.filter((c) => c.result === "PASS").length;
  const failed = report.constraints.filter((c) => c.result === "FAIL").length;
  return `apply-uniques: ${report.result} (${applied} applied, ${failed} failed)`;
}

async function preludeOf(archive: AsyncIterable<Uint8Array>): Promise<Prelude> {
  const events = readArchive(archiveSource(archive))[Symbol.asyncIterator]();
  try {
    const first = await events.next();
    if (first.done || first.value.kind !== "prelude") {
      throw new UsageError("archive-no-prelude", "--archive");
    }
    return first.value.prelude;
  } finally {
    await events.return?.(undefined).catch(() => undefined);
  }
}

export async function run(argv: readonly string[], io: Io, deps: ApplyUniquesCommandDeps = {}): Promise<number> {
  let parsed;
  try {
    parsed = parseCommonArgs(argv, [LOAD_REPORT_FLAG]);
    if (parsed.rest[LOAD_REPORT_FLAG] === undefined) {
      throw new UsageError("flag-required", LOAD_REPORT_FLAG);
    }
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`apply-uniques: ${error.message}`);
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
    if (common.checkArgs) {
      io.out("apply-uniques: arguments ok");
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
    const constraints: ConstraintReport[] = [];
    let failure: LoadFailure | null = null;
    try {
      const prelude = await preludeOf(archiveStream(common.archive));
      const plan = planTarget({
        contracts: inputs.contracts,
        domains: inputs.domains,
        expectDb: common.expectDb,
        namespaces: prelude.namespaces,
        scope: common.scope,
      });
      const deferred = new Set(
        loadReport.constraints
          .filter((c) => c.kind === "unique" && c.result === "SKIPPED" && c.reason === "deferred-empty-oplog")
          .map((c) => `${c.name}\u0000${c.table ?? ""}`),
      );
      for (const step of plan.postLoad) {
        if (step.kind !== "unique") continue;
        if (!deferred.has(`${step.name}\u0000${step.table ?? ""}`)) continue;
        const base = { kind: step.kind, name: step.name, table: step.table };
        if (step.sql === null) {
          constraints.push({ ...base, result: "SKIPPED", sqlstate: null, reason: step.skip });
          continue;
        }
        try {
          await port.exec(step.sql);
          constraints.push({ ...base, result: "PASS", sqlstate: null, reason: null });
        } catch (error) {
          const portError = asPortError(error);
          if (portError === null) throw error;
          constraints.push({ ...base, result: "FAIL", sqlstate: portError.sqlstate, reason: portError.code });
          failure ??= {
            code: "constraint-failed",
            ns: null,
            id: null,
            offset: null,
            path: null,
            table: step.table,
            sqlstate: portError.sqlstate,
            constraint: step.name,
          };
        }
      }
    } finally {
      await port.close();
    }
    const report: ApplyUniquesReport = {
      version: 1,
      result: failure === null ? "PASS" : "FAIL",
      constraints,
      failure,
    };
    const path = writeOutput(out, REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, deps);
    io.out(summary(report));
    io.out(`apply-uniques: wrote ${path}`);
    return report.result === "PASS" ? EXIT.PASS : EXIT.FAIL;
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof InputError ||
      (error instanceof Error && (error.name === "OutRefusal" || error.name === "ArchiveAgeError" || error.name === "TargetPlanError"))
    ) {
      io.err(`apply-uniques: ${error.message}`);
      return EXIT.USAGE;
    }
    const port = asPortError(error);
    if (port !== null) {
      io.err(`apply-uniques: ${port.code}${port.sqlstate === null ? "" : ` (SQLSTATE ${port.sqlstate})`}`);
      return port.code === "connection-env" ? EXIT.USAGE : EXIT.FAIL;
    }
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^E[A-Z]+$/.test(code)) {
      io.err(`apply-uniques: cannot read or write (${code})`);
      return EXIT.FAIL;
    }
    io.err(`apply-uniques: unexpected failure (${error instanceof Error ? error.name : "non-Error"})`);
    return EXIT.FAIL;
  }
}
