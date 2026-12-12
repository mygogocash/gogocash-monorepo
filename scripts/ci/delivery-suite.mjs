#!/usr/bin/env node
// Runs one shard of the delivery suite (`npm run test:delivery-scripts`) for
// the two `delivery scripts · guards` jobs in .depot/workflows/ci.yml.
//
// The suite is one long `node --test` run: 49 files, three at a time on a
// 4-vCPU runner, about 7.5 minutes, and the job that finishes last in every CI
// run it is in (GGC-2237). Two jobs that each run half the files bring it under
// the api tests' path. The file list stays in package.json, so the local
// `npm run test:delivery-scripts` and pre-push keep running the whole suite.
//
// `--test-shard` must come before the file names: node ignores it after them
// and runs every file, so `npm run test:delivery-scripts -- --test-shard=1/2`
// would run the whole suite in both jobs.
//
// Usage: node scripts/ci/delivery-suite.mjs --shard <index>/<total>

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// DELIVERY_SUITE_ROOT is for delivery-suite.test.mjs only: it points the
// runner at a fixture package.json. CI never sets it.
const ROOT = process.env.DELIVERY_SUITE_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SCRIPT_NAME = 'test:delivery-scripts';

/**
 * The `node --test` runs that make up the suite, in order: each `&&`-joined
 * part of the npm script must be `node --test` followed by test files only.
 * Anything else (an option, a pipe, another command) throws, so a later edit
 * to the script cannot be dropped silently from CI.
 */
export function deliverySegments(scriptText) {
  if (typeof scriptText !== 'string' || scriptText.trim() === '') {
    throw new Error(`${SCRIPT_NAME} is missing or empty`);
  }
  return scriptText.split('&&').map((part) => {
    const words = part.trim().split(/\s+/);
    if (words[0] !== 'node' || words[1] !== '--test' || words.length < 3) {
      throw new Error(`${SCRIPT_NAME}: expected "node --test <files>", got "${part.trim()}"`);
    }
    const files = words.slice(2);
    for (const file of files) {
      if (file.startsWith('-') || !/\.test\.mjs$/.test(file)) {
        throw new Error(`${SCRIPT_NAME}: "${file}" is not a test file`);
      }
    }
    return files;
  });
}

export function parseShard(value) {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(value ?? '');
  if (!match || Number(match[1]) > Number(match[2])) {
    throw new Error(`--shard must be <index>/<total> with 1 <= index <= total, got "${value}"`);
  }
  return { index: Number(match[1]), total: Number(match[2]) };
}

function main(argv) {
  const at = argv.indexOf('--shard');
  const { index, total } = parseShard(at === -1 ? undefined : argv[at + 1]);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const segments = deliverySegments(pkg.scripts?.[SCRIPT_NAME]);
  for (const files of segments) {
    console.log(`delivery suite shard ${index}/${total}: node --test over ${files.length} file(s)`);
    const run = spawnSync(process.execPath, ['--test', `--test-shard=${index}/${total}`, ...files], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    if (run.status !== 0) {
      process.exit(run.status ?? 1);
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
