// `migration-loader runbook` (#3022): renders the rehearsal record from a
// load report and a verify report and writes it to a new file.
//
//   runbook --load-report <file> --verify-report <file>
//           --rehearsal 1|2|3|synthetic --target-kind <kind>
//           [--freeze-window-minutes 30] [--archive-key <key>]
//           [--branch-create-ms <ms>] --out <file>
//
// Exit 0: the record was written. 1: a report is unreadable, of another
// shape, or has no T_etl or T_verify. 2: a usage error, including an --out
// that exists or lies inside the repository. Output is value-free.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { EXIT, type Io } from "./io.ts";
import {
  REHEARSALS,
  renderRehearsalRecord,
  RunbookError,
  TARGET_KINDS,
  type RehearsalNumber,
  type TargetKind,
} from "./runbook.ts";
import { budgetCheck } from "./timing.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const MINUTE_MS = 60_000;
const USAGE =
  "usage: runbook --load-report <file> --verify-report <file> --rehearsal 1|2|3|synthetic " +
  "--target-kind ephemeral-postgres-17|planetscale-branch|pglite-synthetic " +
  "[--freeze-window-minutes 30] [--archive-key <key>] [--branch-create-ms <ms>] --out <file>";

class Usage extends Error {}

const DECIMAL = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

function positive(name: string, text: string): number {
  const value = Number(text);
  if (!DECIMAL.test(text) || !Number.isFinite(value) || value <= 0) {
    throw new Usage(`${name} must be a positive number`);
  }
  return value;
}

function inRepository(path: string): boolean {
  const roots = [REPO_ROOT];
  try {
    roots.push(realpathSync(REPO_ROOT));
  } catch {
    // the unresolved root alone
  }
  return roots.some((root) => path === root || path.startsWith(`${root}${sep}`));
}

function readReport(path: string, name: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new RunbookError("report-invalid", name);
  }
}

export async function run(argv: readonly string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        "load-report": { type: "string" },
        "verify-report": { type: "string" },
        rehearsal: { type: "string" },
        "target-kind": { type: "string" },
        "freeze-window-minutes": { type: "string", default: "30" },
        "archive-key": { type: "string" },
        "branch-create-ms": { type: "string" },
        out: { type: "string" },
      },
    }).values;
  } catch {
    io.err(USAGE);
    return EXIT.USAGE;
  }

  let out: string;
  let rehearsal: RehearsalNumber;
  let targetKind: TargetKind;
  let freezeWindowMs: number;
  let branchCreateMs: number | null = null;
  try {
    for (const flag of ["load-report", "verify-report", "rehearsal", "target-kind", "out"] as const) {
      if (parsed[flag] === undefined || parsed[flag] === "") throw new Usage(`--${flag} is required`);
    }
    const rawRehearsal = parsed.rehearsal!;
    const found = REHEARSALS.find((value) => String(value) === rawRehearsal);
    if (found === undefined) throw new Usage("--rehearsal must be 1, 2, 3 or synthetic");
    rehearsal = found;
    const kind = TARGET_KINDS.find((value) => value === parsed["target-kind"]);
    if (kind === undefined) throw new Usage("--target-kind is not a known target kind");
    targetKind = kind;
    freezeWindowMs = Math.round(
      positive("--freeze-window-minutes", parsed["freeze-window-minutes"]!) * MINUTE_MS,
    );
    if (parsed["branch-create-ms"] !== undefined) {
      const text = parsed["branch-create-ms"];
      const value = Number(text);
      if (!DECIMAL.test(text) || !Number.isFinite(value)) {
        throw new Usage("--branch-create-ms must be a non-negative number");
      }
      branchCreateMs = value;
    }
    out = resolve(parsed.out!);
    // Checked before and after the parent exists, so a link cannot point
    // the record into the checkout.
    if (inRepository(out)) throw new Usage("--out must be outside the repository");
    mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
    if (inRepository(join(realpathSync(dirname(out)), basename(out)))) {
      throw new Usage("--out must be outside the repository");
    }
  } catch (error) {
    io.err(error instanceof Usage ? error.message : "--out is not usable");
    io.err(USAGE);
    return EXIT.USAGE;
  }

  let text: string;
  try {
    const record = {
      rehearsal,
      target_kind: targetKind,
      archive_key: parsed["archive-key"] ?? null,
      load: readReport(parsed["load-report"]!, "load-report") as never,
      verify: readReport(parsed["verify-report"]!, "verify-report") as never,
      freeze_window_ms: freezeWindowMs,
      branch_create_ms: branchCreateMs,
    };
    text = renderRehearsalRecord(record);
    const load = record.load as { timings: { t_etl_ms: number } };
    const verify = record.verify as { timings: { t_verify_ms: number } };
    const budget = budgetCheck(
      { t_etl_ms: load.timings.t_etl_ms, t_verify_ms: verify.timings.t_verify_ms },
      freezeWindowMs,
    );
    try {
      writeFileSync(out, text, { flag: "wx", mode: 0o600 });
    } catch {
      io.err("--out must name a file that does not exist yet");
      return EXIT.USAGE;
    }
    io.out(
      `runbook: T_etl ${load.timings.t_etl_ms} ms, T_verify ${verify.timings.t_verify_ms} ms`,
    );
    io.out(
      `runbook: T_etl + T_verify ≤ 1/3 of the freeze window: ${budget.result} (${budget.total_ms} ms of ${budget.budget_ms} ms)`,
    );
    return EXIT.PASS;
  } catch (error) {
    if (error instanceof RunbookError) {
      io.err(`runbook: ${error.message}`);
      return EXIT.FAIL;
    }
    io.err("runbook: unexpected failure");
    return EXIT.FAIL;
  }
}
