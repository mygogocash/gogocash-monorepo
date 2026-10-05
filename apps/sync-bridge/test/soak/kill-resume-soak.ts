// The kill-and-resume soak as a command (#3020 S5). Short by default; the
// 1 h done-when run is an explicit opt-in. Never part of pre-push or ci.yml.
//
//   npm run soak -w @gogocash/sync-bridge -- [--duration 180] [--seed 1]
//     [--kill-min-s 10] [--kill-max-s 40] [--rate 20] [--out <file>]
//
//   # the 1 h run (#3020 done-when): a kill every 1 to 12 minutes, at least 5
//   npm run soak -w @gogocash/sync-bridge -- --duration 3600 --seed <n> \
//     --kill-min-s 60 --kill-max-s 720 --out "$TMPDIR/soak-3020.json"
//
// The replica set comes from SYNC_BRIDGE_TEST_MONGOD (a mongod binary,
// started on a temporary dbpath) or SYNC_BRIDGE_TEST_MONGO_URI (a loopback
// replica set), as for the rs0 tier. The store is a file-backed PGlite under
// the temp directory, or a fresh database on SYNC_BRIDGE_TEST_PG_URL (a
// loopback Postgres; never argv). The report is value-free and written with
// mode 0600. Exit 0 on PASS, 1 on FAIL, 2 on a bad invocation.

import { chmodSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { openRs0 } from "../rs0/replica-set.ts";
import { runSoak } from "./soak.ts";

function usage(why: string): never {
  process.stderr.write(`soak: ${why}\n`);
  process.exit(2);
}

let values: Record<string, string | undefined>;
try {
  ({ values } = parseArgs({
    options: {
      duration: { type: "string", default: "180" },
      seed: { type: "string", default: "1" },
      "kill-min-s": { type: "string", default: "10" },
      "kill-max-s": { type: "string", default: "40" },
      rate: { type: "string", default: "20" },
      out: { type: "string" },
    },
    strict: true,
  }));
} catch (error) {
  usage((error as Error).message);
}

const number = (name: string): number => {
  const parsed = Number(values[name]);
  if (!Number.isFinite(parsed) || parsed <= 0) usage(`--${name} must be a positive number`);
  return parsed;
};
const options = {
  durationS: number("duration"),
  seed: Math.trunc(number("seed")),
  killMinS: number("kill-min-s"),
  killMaxS: number("kill-max-s"),
  ratePerS: number("rate"),
};

const rs = await openRs0().catch((error: unknown) => usage((error as Error).message));
let pass = false;
try {
  const report = await runSoak(rs, { ...options, log: (line) => process.stderr.write(`soak: ${line}\n`) });
  pass = report.verdict === "PASS";
  const { oracle } = report;
  process.stdout.write(
    `soak: verdict ${report.verdict}; ${report.durationS} s, seed ${report.seed}, ${report.backend}; ` +
      `${report.kills} kills (${report.plannedKills} planned), ${report.restarts} restarts; ` +
      `${oracle.groups} groups, ${oracle.compared} documents compared, ${oracle.diffs} diffs, ${oracle.missing} missing, ` +
      `${oracle.extra} extra, ${oracle.typedMismatches} typed mismatches, ${oracle.rebuilt} rebuilt; catch-up ${report.catchUpS} s\n`,
  );
  for (const reason of report.reasons ?? []) process.stdout.write(`soak: FAIL ${reason}\n`);
  if (values.out !== undefined) {
    writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    chmodSync(values.out, 0o600);
  }
} finally {
  await rs.close();
}
process.exit(pass ? 0 : 1);
