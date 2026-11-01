// Contract for docs/agents/LESSONS.md entry shape (shared AI learning loop).
// Warn-only by default — never a merge gate. Strict mode exits non-zero for local use.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { AREAS, parseLessons, validateLessons } from './check-lessons.mjs';

const script = fileURLToPath(new URL('./check-lessons.mjs', import.meta.url));

const VALID = `# Agent lessons

Shared, short pitfalls. Link skills/docs — do not copy them.

## admin

### 2026-10-31 — Fee coupons follow the list Thailand rule
- Lesson: Region admins without TH must not edit coupons they cannot list.
- Why: List/filter and write paths drifted; Used count leaked across regions.
- Source: #4829 (R106), #4818

## money

### 2026-10-31 — Measure before non-THB referral money moves
- Lesson: Count USD referral purchases with a read-only script before allowing USD bonuses.
- Why: Founder measure-first rule (R108/R110); display splits wait on the count.
- Source: #4829 (R108, R110)
`;

test('AREAS lists the six founder-approved lesson sections', () => {
  assert.deepEqual([...AREAS], ['admin', 'api', 'app', 'money', 'CI', 'testing']);
});

test('parseLessons > given valid markdown > then returns entries per area', () => {
  const { entries, unknownAreas } = parseLessons(VALID);
  assert.deepEqual(unknownAreas, []);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].area, 'admin');
  assert.equal(entries[0].date, '2026-10-31');
  assert.match(entries[0].lesson, /Region admins/);
  assert.match(entries[0].why, /List\/filter/);
  assert.match(entries[0].source, /#4829/);
  assert.equal(entries[1].area, 'money');
});

test('validateLessons > given a missing Lesson field > then reports an error', () => {
  const broken = VALID.replace('- Lesson: Region admins', '- Tip: Region admins');
  const issues = validateLessons(parseLessons(broken));
  assert.ok(issues.some((i) => /Lesson/i.test(i)));
});

test('validateLessons > given a bad date heading > then reports an error', () => {
  const broken = VALID.replace('### 2026-10-31 — Fee', '### Oct 31 — Fee');
  const issues = validateLessons(parseLessons(broken));
  assert.ok(issues.some((i) => /date|heading/i.test(i)));
});

test('validateLessons > given Source without a PR number > then reports an error', () => {
  const broken = VALID.replace('Source: #4829 (R106), #4818', 'Source: tribal knowledge');
  const issues = validateLessons(parseLessons(broken));
  assert.ok(issues.some((i) => /Source|#\d+/i.test(i)));
});

test('validateLessons > given an unknown ## area > then reports an error', () => {
  const broken = `${VALID}\n## blockchain\n\n### 2026-10-31 — nope\n- Lesson: x\n- Why: y\n- Source: #1\n`;
  const issues = validateLessons(parseLessons(broken));
  assert.ok(issues.some((i) => /blockchain|unknown area/i.test(i)));
});

test('CLI > warn-only mode exits 0 even when format is wrong', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lessons-'));
  try {
    const file = join(dir, 'LESSONS.md');
    writeFileSync(file, '## admin\n\n### bad\n- Lesson: x\n');
    const result = spawnSync(process.execPath, [script, '--file', file, '--warn-only'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stderr + result.stdout, /warn|issue|heading/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI > strict mode exits 1 when format is wrong', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lessons-'));
  try {
    const file = join(dir, 'LESSONS.md');
    writeFileSync(file, '## admin\n\n### bad\n- Lesson: x\n');
    const result = spawnSync(process.execPath, [script, '--file', file, '--strict'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
