#!/usr/bin/env node
/**
 * Run each gototrack recorded step alone (JEST_TEST_NAME_PATTERN + test:mongo).
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '../../..');
const specPath = path.join(
  root,
  'apps/api/src/gototrack/gototrack.recorded.mongo.spec.ts',
);
const spec = 'src/gototrack/gototrack.recorded.mongo.spec.ts';
const text = readFileSync(specPath, 'utf8');

const titles = [
  ...new Set(
    [...text.matchAll(/'(\d{2}-[a-z0-9-]+)'/g)].map((match) => match[1]),
  ),
].sort();
const results = [];

for (const title of titles) {
  try {
    execSync(`npm run test:mongo -w gogocash-api -- ${spec}`, {
      cwd: root,
      stdio: 'pipe',
      env: { ...process.env, JEST_TEST_NAME_PATTERN: title, CI: '1' },
    });
    results.push({ title, status: 'PASS' });
    process.stderr.write(`[isolation] PASS ${title}\n`);
  } catch (error) {
    results.push({
      title,
      status: 'FAIL',
      detail: String(error.stderr ?? error.stdout ?? '').slice(-600),
    });
    process.stderr.write(`[isolation] FAIL ${title}\n`);
  }
}

const pass = results.filter((r) => r.status === 'PASS').length;
const report = {
  total: titles.length,
  pass,
  fail: titles.length - pass,
  results,
};
const reportPath = path.join(
  tmpdir(),
  'gototrack-recorded-isolation-report.json',
);
writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.error(`report: ${reportPath}`);
console.log(JSON.stringify({ total: report.total, pass, fail: report.fail }));
process.exit(pass === titles.length ? 0 : 1);
