#!/usr/bin/env node
/**
 * The data-access layer rule (Neon move, S1.5, #6395): in a module that has
 * moved behind the layer, only its MongoDB adapter files may reach MongoDB.
 *
 * A file of a listed module may not use `@InjectModel(`, `@InjectConnection(`,
 * `getModelToken(` or `getConnectionToken(` unless its name ends in
 * `.mongo.adapter.ts` (the adapter) or it is a test file. A named exception
 * lets one file keep one use until the ticket that moves it (each exception
 * names that ticket). The list starts empty in Part 1; each module is added in
 * the Part that moves it, so the check only ever holds what has moved.
 *
 * Usage:
 *   node scripts/lint-model-injection.mjs              # apps/api/src, the list below
 *   node scripts/lint-model-injection.mjs --root <dir> --module <name> ...  # tests
 * Exit 0 when clean, 1 with one line per finding.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Modules (folders under apps/api/src) that are behind the layer. */
export const MODULES_BEHIND_THE_LAYER = Object.freeze([]);

/**
 * Uses allowed outside an adapter until a named ticket moves them:
 * { file: path under apps/api/src, token: the call, ticket: '#N', why }.
 */
export const EXCEPTIONS = Object.freeze([]);

const TOKENS = ['@InjectModel(', '@InjectConnection(', 'getModelToken(', 'getConnectionToken('];
const ADAPTER = /\.mongo\.adapter\.ts$/;
const TEST_FILE = /\.(spec|test)\.ts$|\.e2e-spec\.ts$/;

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** Strip comments so a token named in a comment is not a finding. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
}

/**
 * Findings for the listed modules under `srcRoot`, as
 * { file, line, token } with `file` relative to `srcRoot`.
 */
export function findViolations({ srcRoot, modules, exceptions = [] }) {
  const findings = [];
  for (const mod of modules) {
    const dir = path.join(srcRoot, mod);
    if (!fs.existsSync(dir)) {
      findings.push({ file: mod, line: 0, token: 'missing module folder' });
      continue;
    }
    for (const full of listFiles(dir)) {
      const rel = path.relative(srcRoot, full).split(path.sep).join('/');
      if (ADAPTER.test(rel) || TEST_FILE.test(rel)) continue;
      const lines = stripComments(fs.readFileSync(full, 'utf8')).split('\n');
      lines.forEach((text, i) => {
        for (const token of TOKENS) {
          if (!text.includes(token)) continue;
          const excused = exceptions.some((e) => e.file === rel && e.token === token);
          if (!excused) findings.push({ file: rel, line: i + 1, token });
        }
      });
    }
  }
  return findings;
}

function main(argv) {
  let srcRoot = path.join(REPO_ROOT, 'apps/api/src');
  const modules = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') srcRoot = path.resolve(argv[++i]);
    else if (argv[i] === '--module') modules.push(argv[++i]);
  }
  const listed = modules.length > 0 ? modules : MODULES_BEHIND_THE_LAYER;
  const findings = findViolations({
    srcRoot,
    modules: listed,
    exceptions: modules.length > 0 ? [] : EXCEPTIONS,
  });
  for (const f of findings) {
    console.error(`lint-model-injection: ${f.file}:${f.line} uses ${f.token} outside a .mongo.adapter.ts file`);
  }
  if (findings.length === 0) {
    console.log(`lint-model-injection: ok (${listed.length} module(s) behind the layer)`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
