#!/usr/bin/env node
// Warn-only format check for docs/agents/LESSONS.md.
// Default --warn-only exits 0 (advisory). --strict exits 1 on issues.
// Not wired into the Depot ci-gate or pre-push — intentional.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AREAS = Object.freeze(['admin', 'api', 'app', 'money', 'CI', 'testing']);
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

function parseArgs(argv) {
  let file = resolve('docs/agents/LESSONS.md');
  let warnOnly = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--file') {
      file = resolve(argv[++i] ?? '');
    } else if (arg === '--strict') {
      warnOnly = false;
    } else if (arg === '--warn-only') {
      warnOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node scripts/check-lessons.mjs [--file path] [--warn-only|--strict]
Default path: docs/agents/LESSONS.md
Default mode: --warn-only (exit 0; prints issues). --strict exits 1 on issues.
Not a CI merge gate.`);
      process.exit(0);
    }
  }
  return { file, warnOnly };
}

function main() {
  const { file, warnOnly } = parseArgs(process.argv.slice(2));
  let markdown;
  try {
    markdown = readFileSync(file, 'utf8');
  } catch (err) {
    const msg = `cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`;
    if (warnOnly) {
      console.warn(`[check-lessons] warn: ${msg}`);
      process.exit(0);
    }
    console.error(`[check-lessons] ${msg}`);
    process.exit(1);
  }

  const issues = validateLessons(parseLessons(markdown));
  if (issues.length === 0) {
    console.log(`[check-lessons] ok — ${file}`);
    process.exit(0);
  }

  const prefix = warnOnly ? 'warn' : 'error';
  for (const issue of issues) {
    console.error(`[check-lessons] ${prefix}: ${issue}`);
  }
  console.error(
    `[check-lessons] ${issues.length} issue(s) in ${file}` +
      (warnOnly ? ' (warn-only; exit 0)' : ''),
  );
  process.exit(warnOnly ? 0 : 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
