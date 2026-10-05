// The raw-zone spike's arguments (#3019). The target Postgres URL is never an
// argument: it comes from RAW_ZONE_SPIKE_PG_URL only (./cli.ts), so it stays
// out of shell history and the process list. No refusal echoes a value.

export interface SpikeArgs {
  /** The seed: a mongodump --archive of the application database at the day's start. */
  readonly seed: string;
  /** The seed archive is gzipped (mongorestore --gzip). */
  readonly gzip: boolean;
  /** The day: a BSON file of oplog entries after the seed, as mongodump writes local.oplog.rs. */
  readonly oplog: string;
  /** The application database the seed holds and the bridge mirrors. */
  readonly database: string;
  /** The raw-zone-spike/v1 report; never overwritten. */
  readonly out: string;
  /** The code contracts the registry reads; null for packages/db/contracts/code. */
  readonly contractsDir: string | null;
  readonly mongod: string;
  readonly mongorestore: string;
  /** The run stops reading once this has passed and reports end-not-reached. */
  readonly deadlineMinutes: number;
  /**
   * Where the run's temporary directory goes: the local mongod's dbpath, the
   * size of the restored day. Null for the OS temporary directory.
   */
  readonly workDir: string | null;
}

export class SpikeUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpikeUsageError";
  }
}

export const USAGE =
  "usage: cli.ts --seed <archive> [--gzip] --oplog <oplog.bson> --db <database> --out <report.json> " +
  "[--contracts-dir <dir>] [--mongod <binary>] [--mongorestore <binary>] [--deadline-minutes <n>] [--work-dir <dir>]";

/** The bridge's database-name rule (src/config.ts), and its refused server databases. */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const SERVER_DATABASES = new Set(["admin", "config", "local"]);
const MINUTES = /^[1-9]\d{0,4}$/;

const VALUED = new Set([
  "--seed",
  "--oplog",
  "--db",
  "--out",
  "--contracts-dir",
  "--mongod",
  "--mongorestore",
  "--deadline-minutes",
  "--work-dir",
]);

export function parseSpikeArgs(argv: readonly string[]): SpikeArgs {
  const values = new Map<string, string>();
  let gzip = false;
  for (let k = 0; k < argv.length; k += 1) {
    const flag = argv[k]!;
    if (flag === "--gzip") {
      gzip = true;
      continue;
    }
    if (!VALUED.has(flag)) throw new SpikeUsageError(`unknown argument at position ${k + 1}`);
    const value = argv[k + 1];
    if (value === undefined || value.startsWith("--")) throw new SpikeUsageError(`${flag} needs a value`);
    if (values.has(flag)) throw new SpikeUsageError(`${flag} is given twice`);
    values.set(flag, value);
    k += 1;
  }
  const required = (flag: string): string => {
    const value = values.get(flag);
    if (value === undefined || value === "") throw new SpikeUsageError(`${flag} is required`);
    return value;
  };
  const seed = required("--seed");
  const oplog = required("--oplog");
  const database = required("--db");
  const out = required("--out");
  if (!DATABASE_NAME.test(database)) throw new SpikeUsageError("--db must be letters, digits, '_' and '-' only");
  if (SERVER_DATABASES.has(database)) throw new SpikeUsageError("--db names a server database; name the application database");
  const minutes = values.get("--deadline-minutes") ?? "240";
  if (!MINUTES.test(minutes)) throw new SpikeUsageError("--deadline-minutes must be a positive whole number");
  return {
    seed,
    gzip,
    oplog,
    database,
    out,
    contractsDir: values.get("--contracts-dir") ?? null,
    mongod: values.get("--mongod") ?? "mongod",
    mongorestore: values.get("--mongorestore") ?? "mongorestore",
    deadlineMinutes: Number(minutes),
    workDir: values.get("--work-dir") ?? null,
  };
}
