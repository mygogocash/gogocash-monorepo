// The jest reporter of the `api · tests` shard jobs in .depot/workflows/ci.yml.
//
// Jest hands every reporter each spec file's result, with the coverage that
// file's tests collected, and frees that coverage afterwards. This reporter
// keeps two lists from those results and writes them, with jest's own counts,
// to api-test-shard.json in the coverage directory, next to
// coverage-final.json. The join (scripts/ci/api-test-shards.mjs) reads both
// files of every shard.
//
//   testFiles    the spec files this shard ran. The join checks that the
//                shards together ran every spec file jest lists, each one
//                exactly once.
//   loadedFiles  the source files this shard's tests loaded. Jest also writes
//                every other collectCoverageFrom file into coverage-final.json,
//                with zero hits, but it builds that map from a different
//                transform (ES module output, not CommonJS), so its
//                statements, functions and branches do not line up with the
//                map of a loaded file. The join merges, for each file, only the
//                maps of the shards that loaded it: the map one unsharded run
//                builds.
//
// Paths are relative to jest's rootDir (apps/api/src), the base jest's
// --shard hashes. The reporter refuses to start without --shard, or without
// coverage from the babel provider: a whole run needs no join, and v8
// coverage reaches reporters in a different field.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

/** The report's file name, in jest's coverage directory. */
export const SHARD_REPORT = 'api-test-shard.json';

/** Jest's counts the join reads, copied from the aggregated results. */
export const RESULT_COUNTS = [
  'numTotalTestSuites',
  'numPassedTestSuites',
  'numFailedTestSuites',
  'numPendingTestSuites',
  'numRuntimeErrorTestSuites',
  'numTotalTests',
  'numPassedTests',
  'numFailedTests',
  'numPendingTests',
  'numTodoTests',
];

const fromRoot = (rootDir, file) => relative(rootDir, file).split(sep).join('/');

export default class ApiTestShardReporter {
  constructor(globalConfig) {
    const { collectCoverage, coverageDirectory, coverageProvider, rootDir, shard } = globalConfig;
    if (!shard) {
      throw new Error('api-test-shard-reporter runs only in a shard: pass --shard=<index>/<count>');
    }
    if (!collectCoverage || coverageProvider !== 'babel') {
      throw new Error('api-test-shard-reporter needs --coverage from the babel coverage provider');
    }
    this._rootDir = rootDir;
    this._shard = { index: shard.shardIndex, count: shard.shardCount };
    this._out = join(coverageDirectory, SHARD_REPORT);
    this._testFiles = [];
    this._loadedFiles = new Set();
    this._error = undefined;
  }

  onTestResult(_test, testResult) {
    this._testFiles.push(fromRoot(this._rootDir, testResult.testFilePath));
    for (const file of Object.keys(testResult.coverage ?? {})) {
      this._loadedFiles.add(fromRoot(this._rootDir, file));
    }
  }

  onRunComplete(_contexts, results) {
    const counts = Object.fromEntries(RESULT_COUNTS.map((key) => [key, results[key]]));
    const report = {
      shard: this._shard,
      rootDir: this._rootDir,
      results: {
        ...counts,
        snapshotFailure: results.snapshot?.failure === true,
        wasInterrupted: results.wasInterrupted === true,
        runExecError: results.runExecError ? String(results.runExecError.message) : null,
      },
      testFiles: [...this._testFiles].sort(),
      loadedFiles: [...this._loadedFiles].sort(),
    };
    try {
      mkdirSync(dirname(this._out), { recursive: true });
      writeFileSync(this._out, `${JSON.stringify(report)}\n`);
    } catch (error) {
      // Jest fails the run when a reporter reports an error.
      this._error = error;
    }
  }

  getLastError() {
    return this._error;
  }
}
