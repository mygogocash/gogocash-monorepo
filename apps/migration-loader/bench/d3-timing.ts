#!/usr/bin/env node
// The D3 timing harness (#3022, plan section 6 step 4): a synthetic archive
// of N documents through loadArchive, then verifyLoad, then the rehearsal
// record, with T_etl and T_verify judged against T_etl + T_verify <= 1/3 of
// the freeze window.
//
//   node apps/migration-loader/bench/d3-timing.ts --docs N --target pglite|psql --out <dir>
//        [--scope all|present] [--freeze-window-minutes 30]
//
// Synthetic data only (./scale-archive.ts); it never reads a real archive.
// --out is a new or empty directory outside the repository (the loader's
// own --out rule); it receives load-report.json, verify-report.json and
// rehearsal-record.md. --target psql connects through the libpq PG*
// environment exactly as the loader does; point it at a local postgres 17
// (builtin C.UTF-8), never at a shared database.
//
// PGlite timings are labelled pglite-synthetic and are not evidence for the
// budget: only a postgres 17 run measures feasibility. The roughly 1.5M-
// document run is manual: with CI set, more than MAX_CI_DOCS is refused.
//
// Exit 0 when the load and the verify pass (the budget result is reported,
// not enforced), 1 when either fails, 2 for a usage error.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { prepareOut, writeOutput } from "../src/args.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { psqlPort } from "../src/ports/psql.ts";
import type { LoaderPort } from "../src/ports/types.ts";
import { renderRehearsalRecord, type TargetKind } from "../src/runbook.ts";
import { budgetCheck, FREEZE_WINDOW_MS } from "../src/timing.ts";
import { verifyLoad } from "../src/verify.ts";
import { SCALE_DB, scaleArchive } from "./scale-archive.ts";

/** The most documents a run with CI set may generate; the full-size run is manual. */
export const MAX_CI_DOCS = 20_000;

const USAGE =
  "usage: node apps/migration-loader/bench/d3-timing.ts --docs N --target pglite|psql --out <dir> " +
  "[--scope all|present] [--freeze-window-minutes 30]";

interface Io {
  out(line: string): void;
  err(line: string): void;
}

const ms = (value: number) => `${value.toFixed(1)} ms`;

export async function main(argv: readonly string[], io: Io): Promise<number> {
  let values;
  try {
    values = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        docs: { type: "string" },
        target: { type: "string" },
        out: { type: "string" },
        scope: { type: "string", default: "all" },
        "freeze-window-minutes": { type: "string", default: "30" },
      },
    }).values;
  } catch {
    io.err(USAGE);
    return 2;
  }
  const docs = Number(values.docs);
  const minutes = Number(values["freeze-window-minutes"]);
  const target = values.target;
  const scope = values.scope;
  if (
    !/^[1-9][0-9]*$/.test(values.docs ?? "") ||
    !Number.isSafeInteger(docs) ||
    docs < 3 ||
    (target !== "pglite" && target !== "psql") ||
    (scope !== "all" && scope !== "present") ||
    !Number.isFinite(minutes) ||
    minutes <= 0 ||
    values.out === undefined
  ) {
    io.err(USAGE);
    return 2;
  }
  if (process.env.CI !== undefined && process.env.CI !== "" && docs > MAX_CI_DOCS) {
    io.err(`d3-timing: --docs above ${MAX_CI_DOCS} is a manual run, never CI`);
    return 2;
  }
  let out;
  try {
    out = prepareOut(values.out);
  } catch (error) {
    io.err(`d3-timing: ${error instanceof Error ? error.message : "--out refused"}`);
    return 2;
  }

  const targetKind: TargetKind = target === "pglite" ? "pglite-synthetic" : "ephemeral-postgres-17";
  const freezeWindowMs = Math.round(minutes * 60_000);
  const inputs = loadInputs({ registerStatus: "any" });
  // Synthetic only, so a per-run key for the disposition's hmac rows.
  const hmacKey = new Uint8Array(randomBytes(32));
  const spoolDir = mkdtempSync(join(tmpdir(), "d3-timing-"));
  let port: LoaderPort | null = null;
  try {
    port = target === "pglite" ? await pglitePort() : await psqlPort({ env: process.env });
    const shared = {
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      hmacKey,
      expectDb: SCALE_DB,
      spoolDir,
      scope,
    } as const;
    io.out(
      `d3-timing: ${docs} synthetic documents, target ${target} (${targetKind}${target === "pglite" ? ", not budget evidence" : ""})`,
    );
    const load = await loadArchive({
      ...shared,
      archive: scaleArchive({ docs }),
      runKey: new Uint8Array(randomBytes(32)),
    });
    io.out(`d3-timing: load ${load.result}; T_etl ${ms(load.timings.t_etl_ms)}`);
    const verify = await verifyLoad({
      ...shared,
      archive: scaleArchive({ docs }),
      runKey: new Uint8Array(randomBytes(32)),
      loadReport: load,
    });
    io.out(`d3-timing: verify ${verify.result}; T_verify ${ms(verify.timings.t_verify_ms)}`);
    const record = renderRehearsalRecord({
      rehearsal: "synthetic",
      target_kind: targetKind,
      archive_key: null,
      load,
      verify,
      freeze_window_ms: freezeWindowMs,
      branch_create_ms: null,
    });
    const budget = budgetCheck(
      { t_etl_ms: load.timings.t_etl_ms, t_verify_ms: verify.timings.t_verify_ms },
      freezeWindowMs || FREEZE_WINDOW_MS,
    );
    writeOutput(out, "load-report.json", `${JSON.stringify(load, null, 2)}\n`);
    writeOutput(out, "verify-report.json", `${JSON.stringify(verify, null, 2)}\n`);
    writeOutput(out, "rehearsal-record.md", record);
    io.out(
      `d3-timing: budget ${budget.result} (${targetKind}${target === "pglite" ? ", not budget evidence" : ""}): ` +
        `T_etl + T_verify ${ms(budget.total_ms)} of ${budget.budget_ms} ms`,
    );
    io.out(`d3-timing: wrote ${out.path}`);
    return load.result === "PASS" && verify.result === "PASS" ? 0 : 1;
  } catch (error) {
    // Names and codes only: a server or driver message can quote a row.
    const code = (error as { code?: unknown } | null)?.code;
    io.err(
      `d3-timing: ${error instanceof Error ? error.name : "error"}${typeof code === "string" ? ` ${code}` : ""}`,
    );
    return 1;
  } finally {
    await port?.close();
    rmSync(spoolDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main(process.argv.slice(2), {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  }).then((code) => {
    process.exitCode = code;
  });
}
