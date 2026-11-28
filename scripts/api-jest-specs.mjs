import { realpathSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The two jest set-ups in apps/api, in the order they run. `folder` is the
 * set-up's rootDir and `takes` is the suffix an explicit path must have.
 * The e2e script uses the same worker bound as `npm test`.
 */
export const JEST_SETUPS = [
  {
    kind: "unit",
    npmArgs: ["test"],
    folder: "src",
    takes: /\.spec\.ts$/,
    jestArgs: [],
    reportName: "jest-report.json",
  },
  {
    kind: "e2e",
    npmArgs: ["run", "test:e2e"],
    folder: "test",
    takes: /\.e2e-spec\.ts$/,
    jestArgs: ["--maxWorkers=2"],
    reportName: "jest-e2e-report.json",
  },
];

/**
 * Sorts the spec paths given on the command line into the two jest set-ups,
 * as paths relative to apiDir, in the order given, without repeats. Throws
 * ("refused: ...") unless each one is an existing spec file of a set-up: a
 * `.spec.ts` file under src, or a `.e2e-spec.ts` file under test, whose real
 * location is inside apiDir and not under a node_modules folder.
 *
 * With --runTestsByPath, jest fails the whole run on a named path its set-up
 * would run (under its rootDir, matching its testRegex, outside node_modules)
 * only when that path is missing or a folder. Every other path, such as a
 * typo that misses the pattern, a plain folder, a spec under node_modules or
 * another checkout's spec, it drops without a warning while its summary line
 * still lists it, so a run that names other specs passes without it.
 * Refusing here names each such path before any suite runs.
 */
export function pickSpecs(argv, apiDir) {
  const realApiDir = realpathSync(apiDir);
  const picked = { unit: [], e2e: [] };
  for (const arg of argv) {
    if (arg.startsWith("-")) {
      throw new Error(
        `refused: ${arg}: the runner takes spec file paths only, relative to apps/api; it passes no jest option on`,
      );
    }
    const file = path.resolve(apiDir, arg);
    let real;
    try {
      real = realpathSync(file);
    } catch {
      throw new Error(
        `refused: ${arg}: no such file in apps/api. Give spec paths relative to apps/api, as src/withdraw/cut-money.mongo.spec.ts or test/withdraw-balance.e2e-spec.ts`,
      );
    }
    const relative = path.relative(realApiDir, real);
    if (relative.split(path.sep).includes("node_modules")) {
      throw new Error(
        `refused: ${arg} is under a node_modules folder: jest never runs a spec there`,
      );
    }
    const setup = JEST_SETUPS.find(
      ({ folder, takes }) =>
        relative.startsWith(`${folder}${path.sep}`) &&
        takes.test(relative) &&
        statSync(real).isFile(),
    );
    if (!setup) {
      throw new Error(
        `refused: ${arg} is not a spec file of apps/api: give a .spec.ts file under src (npm test) or a .e2e-spec.ts file under test (npm run test:e2e)`,
      );
    }
    const list = picked[setup.kind];
    if (!list.includes(relative)) list.push(relative);
  }
  return picked;
}

/**
 * What a jest `--json` report says ran. `files` lists every spec file in it,
 * `ran` counts the tests that passed or failed, and `failed` those that
 * failed. A spec file in which no test ran is in `failedFiles` when jest
 * marks it failed (it threw before any test: an import, a compile or a
 * set-up error), and otherwise in `skippedFiles` (its gate variable is unset,
 * or its tests are all skipped); a test skipped in a file that ran is in
 * `skippedTests`. Throws on a report that is not jest's.
 */
export function summarizeJestReport(report) {
  if (!Array.isArray(report?.testResults)) {
    throw new Error("it has no testResults list");
  }
  let ran = 0;
  let failed = 0;
  const files = [];
  const skippedFiles = [];
  const failedFiles = [];
  const skippedTests = [];
  for (const file of report.testResults) {
    files.push(String(file?.name));
    const tests = Array.isArray(file?.assertionResults)
      ? file.assertionResults
      : [];
    const done = tests.filter(
      (test) => test?.status === "passed" || test?.status === "failed",
    );
    ran += done.length;
    failed += done.filter((test) => test.status === "failed").length;
    if (done.length === 0) {
      (file?.status === "failed" ? failedFiles : skippedFiles).push(
        String(file?.name),
      );
      continue;
    }
    for (const test of tests) {
      if (!done.includes(test)) {
        skippedTests.push({
          file: String(file?.name),
          name: String(test?.fullName ?? test?.title),
        });
      }
    }
  }
  return { ran, failed, files, skippedFiles, failedFiles, skippedTests };
}
