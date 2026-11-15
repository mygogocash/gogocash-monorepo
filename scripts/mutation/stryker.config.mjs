// StrykerJS config for the changed-files mutation run (#6454).
//
// Run it through `npm run mutation:changed` (scripts/mutation-changed.mjs),
// which starts Stryker from apps/api and passes the spec files to use in the
// MUTATION_SPEC_FILES environment variable. Every relative path below is
// relative to apps/api. How to read the output: knowledge/testing/mutation.md.

export const SPEC_FILES_ENV = 'MUTATION_SPEC_FILES';

// A direct child of the repo root, so each sandbox (<tempDirName>/sandbox-xxxx)
// sits two levels below it, as apps/api does. The audit scanners find the repo
// root as `<api root>/../..` and read real repo files from there.
export const TEMP_DIR_NAME = '../../.stryker-tmp';

/** Stryker's JSON report; `--summary` reads its score table from here. */
export const JSON_REPORT_FILE = '../../.stryker-reports/mutation.json';

/** A spec path relative to apps/api, such as `src/audit/x.spec.ts`. */
const SPEC_PATH = /^src\/[\w./-]+\.spec\.ts$/;

/** A pattern no file path matches: the run then finds no test and stops. */
const MATCH_NOTHING = '(?!)';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The spec list the wrapper passed, or none when it is missing or malformed. */
export function specFilesFromEnv(env = process.env) {
  try {
    const parsed = JSON.parse(env[SPEC_FILES_ENV] ?? '');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry) => typeof entry === 'string' && SPEC_PATH.test(entry));
  } catch {
    return [];
  }
}

export function buildStrykerConfig({ specFiles }) {
  // Jest only sees these spec files. With Jest's own testRegex, the
  // --findRelatedTests run on a widely imported file (legacy-cron-gate.ts has
  // 63 importers) loads hundreds of specs in one process and runs out of
  // memory. An empty list must not fall back to every spec, so it matches none.
  const testRegex =
    specFiles.length > 0
      ? specFiles.map((file) => `(^|/)${escapeRegExp(file)}$`)
      : [MATCH_NOTHING];
  return {
    testRunner: 'jest',
    coverageAnalysis: 'perTest',
    // The API's test script sets --experimental-vm-modules; the test runner
    // processes need it too. The caller's NODE_OPTIONS is passed through as is.
    testRunnerNodeArgs: ['--experimental-vm-modules'],
    jest: {
      projectType: 'custom',
      // apps/api/package.json carries the Jest config (rootDir src, @swc/jest).
      configFile: 'package.json',
      enableFindRelatedTests: true,
      config: { testRegex },
    },
    // swc only strips types, so nothing type-checks the sandbox and the
    // `// @ts-nocheck` line Stryker would add atop every source buys nothing.
    // It would move every line by one and strip `// @ts-` comments, and the
    // audit scanners read those sources as text.
    disableTypeChecks: false,
    tempDirName: TEMP_DIR_NAME,
    cleanTempDir: 'always',
    reporters: ['clear-text', 'progress', 'html', 'json'],
    clearTextReporter: { reportTests: false, logTests: true, maxTestsToLog: 3 },
    htmlReporter: { fileName: '../../.stryker-reports/mutation.html' },
    jsonReporter: { fileName: JSON_REPORT_FILE },
    // Report only: a blocking threshold is a later decision (#6454).
    thresholds: { high: 80, low: 60, break: null },
  };
}

export default buildStrykerConfig({ specFiles: specFilesFromEnv() });
