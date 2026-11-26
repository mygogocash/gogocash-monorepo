// Contract for docs/agents/LESSONS.md entry shape (shared AI learning loop).
// Warn-only by default — never a merge gate. Strict mode exits non-zero for local use.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scrubGitEnv } from './lib/scrub-git-env.mjs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  AREAS,
  parseLessons,
  validateLessonFile,
  validateLessonsDir,
  validateLessons,
} from './check-lessons.mjs';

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

test('AREAS lists the seven founder-approved lesson sections', () => {
  assert.deepEqual([...AREAS], ['admin', 'api', 'app', 'money', 'CI', 'testing', 'agents']);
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

// ---- one file per lesson (card #5818) ----

const GOOD_FILE = `# Keep the foot pinned

- Lesson: Pin the foot of a full-height column.
- Why: The foot fell below the fold at 720px.
- Source: #5787
`;

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'lessons-dir-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function addLesson(root, area, name, content = GOOD_FILE) {
  mkdirSync(join(root, area), { recursive: true });
  writeFileSync(join(root, area, name), content);
}

test('validateLessonFile > given a well-formed file > then no issues', () => {
  assert.deepEqual(validateLessonFile('admin', '2026-11-07-pin-the-foot.md', GOOD_FILE), []);
});

test('validateLessonFile > given an unknown area folder > then reports it', () => {
  const issues = validateLessonFile('blockchain', '2026-11-07-x.md', GOOD_FILE);
  assert.ok(issues.some((i) => /not an area/.test(i)));
});

test('validateLessonFile > given a bad name pattern > then reports it', () => {
  for (const name of ['pin-the-foot.md', '2026-11-07_Pin.md', '2026-11-07-Pin-Foot.md', '2026-11-07-x.txt']) {
    const issues = validateLessonFile('admin', name, GOOD_FILE);
    assert.ok(issues.some((i) => /file name must be/.test(i)), name);
  }
});

test('validateLessonFile > given an impossible date > then reports it', () => {
  const issues = validateLessonFile('admin', '2026-02-31-pin.md', GOOD_FILE);
  assert.ok(issues.some((i) => /not a real date/.test(i)));
});

test('validateLessonFile > given a missing bullet > then names the bullet', () => {
  for (const label of ['Lesson', 'Why', 'Source']) {
    const broken = GOOD_FILE.replace(new RegExp(`^- ${label}:.*\\n`, 'm'), '');
    const issues = validateLessonFile('admin', '2026-11-07-pin.md', broken);
    assert.ok(issues.some((i) => i.includes(`missing "- ${label}:`)), label);
  }
});

test('validateLessonFile > given two Lesson bullets > then asks for one lesson per file', () => {
  const issues = validateLessonFile('admin', '2026-11-07-pin.md', `${GOOD_FILE}- Lesson: another\n`);
  assert.ok(issues.some((i) => /one lesson per file/.test(i)));
});

test('validateLessonFile > given no title line or a Source without a PR > then reports each', () => {
  const noTitle = validateLessonFile('admin', '2026-11-07-pin.md', GOOD_FILE.replace('# Keep the foot pinned\n', ''));
  assert.ok(noTitle.some((i) => /# short title/.test(i)));
  const noPr = validateLessonFile('admin', '2026-11-07-pin.md', GOOD_FILE.replace('#5787', 'tribal'));
  assert.ok(noPr.some((i) => /PR number/.test(i)));
});

test('validateLessonsDir > given a stray file at the root or a nested folder > then reports it', () => {
  withDir((dir) => {
    writeFileSync(join(dir, 'README.md'), '# ok');
    writeFileSync(join(dir, '2026-11-07-loose.md'), GOOD_FILE);
    mkdirSync(join(dir, 'admin', 'deep'), { recursive: true });
    const issues = validateLessonsDir(dir);
    assert.equal(issues.length, 2, issues.join('\n'));
    assert.ok(issues.some((i) => /area folder/.test(i)));
    assert.ok(issues.some((i) => /nested/.test(i)));
  });
});

test('CLI > default run validates the archive and the folder together, strict', () => {
  withDir((dir) => {
    const archive = join(dir, 'LESSONS.md');
    writeFileSync(archive, VALID);
    const folder = join(dir, 'lessons');
    addLesson(folder, 'admin', '2026-11-07-pin-the-foot.md');
    const run = () =>
      spawnSync(process.execPath, [script, '--file', archive, '--dir', folder, '--strict'], {
        encoding: 'utf8',
      });
    assert.equal(run().status, 0);
    addLesson(folder, 'admin', 'bad-name.md');
    const bad = run();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /file name must be/);
    // a broken archive fails the same run
    rmSync(join(folder, 'admin', 'bad-name.md'));
    writeFileSync(archive, '## admin\n\n### bad\n- Lesson: x\n');
    assert.equal(run().status, 1);
  });
});

test('CLI > the repo archive and lessons folder pass --strict', () => {
  const result = spawnSync(process.execPath, [script, '--strict'], {
    encoding: 'utf8',
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

function vcs(cwd, ...args) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...scrubGitEnv(),
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    },
  });
}

function setupRepo(dir) {
  vcs(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'LESSONS.md'), readFileSync(new URL('../docs/agents/LESSONS.md', import.meta.url)));
  mkdirSync(join(dir, 'lessons'), { recursive: true });
  writeFileSync(join(dir, 'lessons', 'README.md'), '# readme\n');
  vcs(dir, 'add', '-A');
  vcs(dir, 'commit', '-q', '-m', 'base');
}

test('merge proof > two branches that each add a lesson file merge with no conflict', () => {
  withDir((dir) => {
    setupRepo(dir);
    for (const [branch, name] of [
      ['one', '2026-11-07-first-lesson.md'],
      ['two', '2026-11-07-second-lesson.md'],
    ]) {
      vcs(dir, 'switch', '-q', '-c', branch, 'main');
      addLesson(join(dir, 'lessons'), 'admin', name);
      vcs(dir, 'add', '-A');
      vcs(dir, 'commit', '-q', '-m', branch);
    }
    vcs(dir, 'switch', '-q', 'main');
    assert.equal(vcs(dir, 'merge', '--no-ff', '-q', '-m', 'm1', 'one').status, 0);
    const second = vcs(dir, 'merge', '--no-ff', '-q', '-m', 'm2', 'two');
    assert.equal(second.status, 0, second.stdout + second.stderr);
    const check = spawnSync(
      process.execPath,
      [script, '--strict', '--file', join(dir, 'LESSONS.md'), '--dir', join(dir, 'lessons')],
      { encoding: 'utf8' },
    );
    assert.equal(check.status, 0, check.stderr);
  });
});

test('merge proof > control: two branches that each add an entry at the top of LESSONS.md do conflict', () => {
  withDir((dir) => {
    setupRepo(dir);
    for (const branch of ['one', 'two']) {
      vcs(dir, 'switch', '-q', '-c', branch, 'main');
      const text = readFileSync(join(dir, 'LESSONS.md'), 'utf8').replace(
        '## admin\n\n',
        `## admin\n\n### 2026-11-07 — ${branch}\n- Lesson: a\n- Why: b\n- Source: #1\n\n`,
      );
      writeFileSync(join(dir, 'LESSONS.md'), text);
      vcs(dir, 'commit', '-q', '-am', branch);
    }
    vcs(dir, 'switch', '-q', 'main');
    vcs(dir, 'merge', '-q', '-m', 'm1', 'one');
    const second = vcs(dir, 'merge', '-q', '-m', 'm2', 'two');
    assert.notEqual(second.status, 0);
    assert.match(second.stdout + second.stderr, /CONFLICT/);
  });
});
