#!/usr/bin/env node
// Format check for agent lessons (card #5818): the read-only archive
// docs/agents/LESSONS.md plus one file per lesson in
// docs/agents/lessons/<area>/<YYYY-MM-DD>-<slug>.md.
// Default --warn-only exits 0 (advisory). --strict exits 1 on issues.
// Not wired into the Depot ci-gate or pre-push — intentional.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AREAS = Object.freeze(['admin', 'api', 'app', 'money', 'CI', 'testing', 'agents']);
const AREA_SET = new Set(AREAS);

const HEADING_RE = /^### (\d{4}-\d{2}-\d{2}) — (.+)$/;
const FIELD_RE = /^- (Lesson|Why|Source):\s+(.+)$/;
const PR_RE = /#\d+/;

/**
 * @param {string} markdown
 * @returns {{ entries: Array<{area:string,date:string,title:string,lesson:string,why:string,source:string,line:number}>, unknownAreas: string[] }}
 */
export function parseLessons(markdown) {
  const lines = markdown.split(/\r?\n/);
  const entries = [];
  const unknownAreas = [];
  let area = null;
  /** @type {null | {area:string,date:string,title:string,lesson:string,why:string,source:string,line:number}} */
  let current = null;

  const pushCurrent = () => {
    if (current) entries.push(current);
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const areaMatch = /^## (.+)$/.exec(line);
    if (areaMatch) {
      pushCurrent();
      const name = areaMatch[1].trim();
      if (!AREA_SET.has(name)) {
        unknownAreas.push(name);
        area = null;
      } else {
        area = name;
      }
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      pushCurrent();
      current = {
        area: area ?? '',
        date: heading[1],
        title: heading[2].trim(),
        lesson: '',
        why: '',
        source: '',
        line: i + 1,
      };
      continue;
    }

    // Soft-fail path for headings that look like entries but break the date contract.
    if (line.startsWith('### ') && area) {
      pushCurrent();
      current = {
        area,
        date: '',
        title: line.slice(4).trim(),
        lesson: '',
        why: '',
        source: '',
        line: i + 1,
      };
      continue;
    }

    const field = FIELD_RE.exec(line);
    if (field && current) {
      const key = field[1].toLowerCase();
      current[key] = field[2].trim();
    }
  }
  pushCurrent();

  return { entries, unknownAreas };
}

/**
 * @param {{ entries: ReturnType<typeof parseLessons>['entries'], unknownAreas: string[] }} parsed
 * @returns {string[]}
 */
export function validateLessons(parsed) {
  const issues = [];
  for (const name of parsed.unknownAreas) {
    issues.push(`unknown area "## ${name}" — use one of: ${AREAS.join(', ')}`);
  }
  for (const entry of parsed.entries) {
    const where = entry.line ? `line ${entry.line}` : entry.title || 'entry';
    if (!entry.area) {
      issues.push(`${where}: entry is not under a known ## area`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
      issues.push(`${where}: heading must be "### YYYY-MM-DD — title"`);
    }
    if (!entry.lesson) issues.push(`${where}: missing "- Lesson: …"`);
    if (!entry.why) issues.push(`${where}: missing "- Why: …"`);
    if (!entry.source) {
      issues.push(`${where}: missing "- Source: …"`);
    } else if (!PR_RE.test(entry.source)) {
      issues.push(`${where}: Source must cite a PR number (#NNNN)`);
    }
  }
  return issues;
}

const FILE_NAME_RE = /^(\d{4})-(\d{2})-(\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const TITLE_RE = /^# (\S.*)$/;

function isRealDate(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * Validate one lesson file from docs/agents/lessons/<area>/<name>.md.
 * @param {string} area folder name the file sits in
 * @param {string} name file name
 * @param {string} markdown file content
 * @returns {string[]}
 */
export function validateLessonFile(area, name, markdown) {
  const where = `${area}/${name}`;
  const issues = [];
  if (!AREA_SET.has(area)) {
    issues.push(`${where}: folder "${area}" is not an area — use one of: ${AREAS.join(', ')}`);
  }
  const nameMatch = FILE_NAME_RE.exec(name);
  if (!nameMatch) {
    issues.push(`${where}: file name must be "YYYY-MM-DD-kebab-slug.md"`);
  } else if (!isRealDate(Number(nameMatch[1]), Number(nameMatch[2]), Number(nameMatch[3]))) {
    issues.push(`${where}: "${nameMatch[1]}-${nameMatch[2]}-${nameMatch[3]}" is not a real date`);
  }
  const lines = markdown.split(/\r?\n/);
  const titles = lines.filter((l) => TITLE_RE.test(l));
  if (titles.length !== 1 || !TITLE_RE.test(lines.find((l) => l.trim() !== '') ?? '')) {
    issues.push(`${where}: start with exactly one "# short title" line`);
  }
  const fields = { lesson: [], why: [], source: [] };
  for (const line of lines) {
    const field = FIELD_RE.exec(line);
    if (field) fields[field[1].toLowerCase()].push(field[2].trim());
  }
  for (const [key, label] of [['lesson', 'Lesson'], ['why', 'Why'], ['source', 'Source']]) {
    if (fields[key].length === 0) issues.push(`${where}: missing "- ${label}: …"`);
    else if (fields[key].length > 1) issues.push(`${where}: more than one "- ${label}: …" (one lesson per file)`);
  }
  if (fields.source.length === 1 && !PR_RE.test(fields.source[0])) {
    issues.push(`${where}: Source must cite a PR number (#NNNN)`);
  }
  return issues;
}

/**
 * Validate every file under a lessons folder. README.md at the root is allowed.
 * @param {string} dir
 * @returns {string[]}
 */
export function validateLessonsDir(dir) {
  const issues = [];
  if (!existsSync(dir)) return [`lessons folder ${dir} does not exist`];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (!statSync(full).isDirectory()) {
      if (entry !== 'README.md') issues.push(`${entry}: put lessons in an area folder (${AREAS.join(', ')})`);
      continue;
    }
    for (const name of readdirSync(full).sort()) {
      const file = join(full, name);
      if (statSync(file).isDirectory()) {
        issues.push(`${entry}/${name}: no nested folders inside an area`);
        continue;
      }
      issues.push(...validateLessonFile(entry, name, readFileSync(file, 'utf8')));
    }
  }
  return issues;
}

function parseArgs(argv) {
  let file = resolve('docs/agents/LESSONS.md');
  let dir = resolve('docs/agents/lessons');
  let fileOnly = false;
  let dirOnly = false;
  let warnOnly = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--file') {
      file = resolve(argv[++i] ?? '');
      fileOnly = true;
    } else if (arg === '--dir') {
      dir = resolve(argv[++i] ?? '');
      dirOnly = true;
    } else if (arg === '--strict') {
      warnOnly = false;
    } else if (arg === '--warn-only') {
      warnOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node scripts/check-lessons.mjs [--file path] [--dir path] [--warn-only|--strict]
Default: validates the archive docs/agents/LESSONS.md and every file in docs/agents/lessons/.
--file alone checks only that archive-shaped file; --dir alone checks only that folder.
Default mode: --warn-only (exit 0; prints issues). --strict exits 1 on issues.
Not a CI merge gate.`);
      process.exit(0);
    }
  }
  return { file, dir, fileOnly, dirOnly, warnOnly };
}

function main() {
  const { file, dir, fileOnly, dirOnly, warnOnly } = parseArgs(process.argv.slice(2));
  const checkArchive = !dirOnly || fileOnly;
  const checkDir = !fileOnly || dirOnly;
  const issues = [];
  const targets = [];

  if (checkArchive) {
    targets.push(file);
    try {
      issues.push(...validateLessons(parseLessons(readFileSync(file, 'utf8'))));
    } catch (err) {
      issues.push(`cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (checkDir) {
    targets.push(dir);
    issues.push(...validateLessonsDir(dir));
  }

  const label = targets.join(' + ');
  if (issues.length === 0) {
    console.log(`[check-lessons] ok — ${label}`);
    process.exit(0);
  }

  const prefix = warnOnly ? 'warn' : 'error';
  for (const issue of issues) {
    console.error(`[check-lessons] ${prefix}: ${issue}`);
  }
  console.error(
    `[check-lessons] ${issues.length} issue(s) in ${label}` +
      (warnOnly ? ' (warn-only; exit 0)' : ''),
  );
  process.exit(warnOnly ? 0 : 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
