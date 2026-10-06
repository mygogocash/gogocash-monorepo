// Lists the top-level tests of the conformance tiers (#3018; plan §14.2-B)
// without running one. The tiers are exactly the files `npm run test:rs0`,
// `test:pg` and `test:e2e` run, read from package.json, and an id is the
// (file, name) pair node:test reports for the test, so the case registry
// (./cases.ts) names the same thing the run's results file does.
//
// The child imports every tier file with node:test replaced by a recorder:
// test() records its name and never calls the body, and hooks are ignored. No
// engine is reached. The Postgres tiers register their suites only when
// SYNC_BRIDGE_TEST_PG_URL is set, so the child gets a placeholder loopback URL
// that nothing connects to; every other target variable is removed. Names are
// code-authored titles; nothing here reads or prints a value.

import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

/** One top-level test: its file relative to apps/sync-bridge, and its full name. */
export interface TestId {
  readonly file: string;
  readonly name: string;
}

/** The conformance tiers, by package script. */
export const TIERS = ["rs0", "pg", "e2e"] as const;
export type Tier = (typeof TIERS)[number];

export const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SELF = fileURLToPath(import.meta.url);

/** A loopback placeholder: the Postgres tiers construct a lazy pool on it and never connect. */
const PLACEHOLDER_PG_URL = "postgres://list-tests@127.0.0.1:9/list_tests";
const TARGET_VARIABLES = [
  "SYNC_BRIDGE_TEST_MONGOD",
  "SYNC_BRIDGE_TEST_MONGO_URI",
  "SYNC_BRIDGE_TEST_AUTH_MONGO_URI",
  "SYNC_BRIDGE_TEST_MONGO_INITIATE",
  "SYNC_BRIDGE_REQUIRE_MONGO",
  "SYNC_BRIDGE_REQUIRE_PG",
  "SYNC_BRIDGE_TEST_MONGO_CONTAINER",
  "SYNC_BRIDGE_TEST_MONGODUMP",
  "SYNC_BRIDGE_REQUIRE_DUMP",
];

/** The files a tier's package script runs, relative to apps/sync-bridge and sorted. */
export function tierFiles(tier: Tier): string[] {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    scripts: Record<string, string>;
  };
  const script = manifest.scripts[`test:${tier}`];
  const pattern = /^node --test (?:--test-concurrency=1 )?(test\/\S+\.test\.ts)$/.exec(script ?? "")?.[1];
  if (pattern === undefined) throw new Error(`package.json test:${tier} is not "node --test [--test-concurrency=1] <glob>"`);
  return globSync(pattern, { cwd: PACKAGE_ROOT }).map((file) => file.split("\\").join("/")).sort();
}

/** Every top-level test of the three tiers, in tier and file order. */
export function listConformanceTests(): TestId[] {
  const env: NodeJS.ProcessEnv = { ...process.env, SYNC_BRIDGE_TEST_PG_URL: PLACEHOLDER_PG_URL };
  for (const name of TARGET_VARIABLES) delete env[name];
  const files = TIERS.flatMap(tierFiles);
  const child = spawnSync(process.execPath, [SELF, ...files], {
    cwd: PACKAGE_ROOT,
    env,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (child.status !== 0) {
    throw new Error(`list-tests exited ${child.status ?? child.signal}: ${child.stderr.slice(-2000)}`);
  }
  return JSON.parse(child.stdout) as TestId[];
}

// ------------------------------------------------------------------- child

const RECORDER_KEY = "__syncBridgeListTests";

interface Recorder {
  current: string;
  readonly tests: TestId[];
}

// The node:test stand-in, as an ES module. test(), it(), describe() and
// suite() record a name (a describe is one top-level entry, never entered);
// everything else is inert.
const STUB = `
const recorder = globalThis[${JSON.stringify(RECORDER_KEY)}];
const nameOf = (args) => {
  const first = args[0];
  if (typeof first === "string") return first;
  const fn = args.find((arg) => typeof arg === "function");
  return fn?.name || "<anonymous>";
};
const record = (...args) => { recorder.tests.push({ file: recorder.current, name: nameOf(args) }); };
const inert = () => {};
export const test = Object.assign(record, { skip: record, todo: record, only: record });
export const it = test;
export const describe = test;
export const suite = test;
export const before = inert;
export const after = inert;
export const beforeEach = inert;
export const afterEach = inert;
export const mock = new Proxy({}, { get: () => inert });
export default test;
`;

async function listInChild(files: readonly string[]): Promise<void> {
  const recorder: Recorder = { current: "", tests: [] };
  (globalThis as Record<string, unknown>)[RECORDER_KEY] = recorder;
  const stubUrl = `data:text/javascript,${encodeURIComponent(STUB)}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "node:test") return { url: stubUrl, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  for (const file of files) {
    recorder.current = file;
    await import(pathToFileURL(`${PACKAGE_ROOT}${file}`).href);
  }
  process.stdout.write(JSON.stringify(recorder.tests), () => process.exit(0));
}

if (import.meta.main) await listInChild(process.argv.slice(2));
