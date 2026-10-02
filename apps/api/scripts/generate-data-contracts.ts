import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import {
  REGENERATE_COMMANDS,
  buildCodeContracts,
  diffPlan,
  planContracts,
  readCommittedFingerprints,
  staleContractFiles,
} from './data-contracts/build-contracts';

/**
 * Writes packages/db/contracts/code/<collection>.json and
 * code-fingerprints.json from the code (#3044). It reads source files only
 * and never connects to a database.
 *
 *   --check  exit 1 and list every file --bump would change
 *   --bump   regenerate, giving each changed contract the next version
 *
 * Output is collection names, file paths and counts, never a value.
 */
const REPO_ROOT = resolve(__dirname, '../../..');

function usage(): never {
  process.stderr.write(
    'usage: npm run generate:data-contracts -w gogocash-api -- --check | --bump\n',
  );
  process.exit(2);
}

function writeAtomically(file: string, content: string): void {
  const path = resolve(REPO_ROOT, file);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

function main(argv: readonly string[]): number {
  if (argv.length !== 1 || !['--check', '--bump'].includes(argv[0]!)) usage();
  const mode = argv[0];

  const built = buildCodeContracts(REPO_ROOT);
  if (built.findings.length > 0) {
    for (const finding of built.findings) {
      process.stderr.write(
        `data-contracts: ${finding.code} ${finding.subject}: ${finding.detail}\n`,
      );
    }
    process.stderr.write(
      `data-contracts: ${built.findings.length} findings; nothing written\n`,
    );
    return 2;
  }
  const plan = planContracts(
    built.contracts,
    readCommittedFingerprints(REPO_ROOT),
  );

  if (mode === '--check') {
    const differing = diffPlan(REPO_ROOT, plan);
    if (differing.length > 0) {
      for (const file of differing) {
        process.stderr.write(`data-contracts: stale ${file}\n`);
      }
      process.stderr.write(
        `data-contracts: run ${REGENERATE_COMMANDS} and commit the result\n`,
      );
      return 1;
    }
    process.stdout.write(
      `data-contracts: up to date (${built.contracts.length} contracts: ${built.report.modelCollections} model, ${built.report.rawOnlyCollections} raw-only)\n`,
    );
    return 0;
  }

  for (const file of staleContractFiles(REPO_ROOT, plan)) {
    rmSync(resolve(REPO_ROOT, file));
  }
  for (const [file, content] of plan.files) writeAtomically(file, content);
  process.stdout.write(
    `data-contracts: ${built.contracts.length} contracts (${built.report.modelCollections} model, ${built.report.rawOnlyCollections} raw-only); added ${plan.added.length}, bumped ${plan.bumped.length}, removed ${plan.removed.length}\n`,
  );
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  // Coded errors carry file paths, entry indexes and schema keys, never a
  // document value (nothing here reads a database), so they print in full.
  const message =
    error instanceof Error && /^[A-Z][A-Z0-9_]+(?: |$)/.test(error.message)
      ? error.message
      : `UNEXPECTED_FAILURE ${error instanceof Error ? error.name : typeof error}`;
  process.stderr.write(`data-contracts failed: ${message}\n`);
  process.exitCode = 1;
}
