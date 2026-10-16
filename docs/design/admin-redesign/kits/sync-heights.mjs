#!/usr/bin/env node
// Measures every board on the canvas and compares the result with the height recorded for it.
//
// Usage: node kits/sync-heights.mjs [--only=Brands,BrandsEdit] [--write [--grow]]
//   Prints board, width, recorded h, measured h, and status for each board. Exit 1 if a board cannot be measured.
//   A wrapper board (<dc-import name="X" start-view|start-step|stage="...">) is measured as board X with those props.
//   --write sets every height that must match: $preview (in canvas/parts for the seven boards built from parts,
//   then build_member.py runs again), the hint-size of a wrapper board, and h in canvas/project/canvas.json.
//   Needs Google Chrome at its default macOS path, or set CHROME to another binary. Run it with network access,
//   so DM Sans loads. Run --write on your own copy and review the diff before you publish.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KITS = path.dirname(fileURLToPath(import.meta.url));
const CANVAS = path.join(path.dirname(KITS), 'canvas');
const PROJECT = path.join(CANVAS, 'project');
const CANVAS_JSON = path.join(PROJECT, 'canvas.json');
const RENDER = path.join(KITS, 'give-kit', 'render_any.js');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WINDOW_H = 100; // Window height for the dump. Low, so a short board is not floored to the viewport height.
const JOBS = 4;

const args = process.argv.slice(2);
const write = args.includes('--write');
// --grow writes only boards that are taller than recorded. Shrinking can hide a side panel's content, because the
// panel scrolls inside the board: the static render measures the page, not the open panel.
const grow = args.includes('--grow');
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice(7).split(',').map((s) => s.trim()).filter(Boolean).map((s) => (s.endsWith('.dc.html') ? s : s + '.dc.html')) : null;
const unknown = args.filter((a) => a !== '--write' && a !== '--grow' && !a.startsWith('--only='));
if (unknown.length) { console.error('unknown argument: ' + unknown.join(' ') + '\nusage: node kits/sync-heights.mjs [--only=Board,Board] [--write [--grow]]'); process.exit(2); }

function run(cmd, cmdArgs, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, cmdArgs, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); } else resolve({ stdout, stderr });
    });
  });
}
const firstLine = (e) => String((e.stderr || '').trim().split('\n').pop() || e.message).slice(0, 160);
const camel = (s) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());

// A board's render target: itself, or the board a wrapper imports, with the wrapper's attributes as props.
async function plan(file, projectDir) {
  const html = await fs.readFile(path.join(projectDir, file), 'utf8');
  const m = /<dc-import\s+name="([^"]+)"([^>]*)>/.exec(html);
  if (!m) return { file, target: file, props: {}, wrapper: false, preview: await previewOf(file, html) };
  const props = {};
  for (const a of m[2].matchAll(/([\w-]+)="([^"]*)"/g)) if (a[1] !== 'hint-size') props[camel(a[1])] = a[2];
  const hint = /hint-size="[^"]*?(\d+)px"/.exec(html);
  return { file, target: m[1] + '.dc.html', props, wrapper: true, preview: await previewOf(file, html), hint: hint ? Number(hint[1]) : null };
}
// The $preview height a board records: in canvas/parts for the boards built from parts, else in the board itself.
async function previewOf(file, html) {
  const parts = await builtFromParts();
  const src = parts.has(file) ? await fs.readFile(path.join(CANVAS, 'parts', parts.get(file) + '.html'), 'utf8') : html;
  const m = /"\$preview":\{[^}]*?"height":(\d+)/.exec(src);
  return m ? Number(m[1]) : null;
}
// A board is in step only when canvas.json h, $preview and (for a wrapper) hint-size all equal the measured height.
const stale = (r) => !r.error && (r.measured !== r.recorded || r.preview !== r.measured || (r.wrapper && r.hint !== r.measured));

async function measure(projectDir, target, props, width, tmp, slot, tag) {
  const page = path.join(tmp, tag + '.html');
  await run(process.execPath, [RENDER, path.join(projectDir, target), JSON.stringify({ props }), page]);
  // A slow font request can stop the measuring script before it writes docH, so try twice.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { stdout } = await run(CHROME, ['--headless', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
      '--user-data-dir=' + path.join(tmp, 'profile-' + slot), '--virtual-time-budget=3000',
      '--window-size=' + width + ',' + WINDOW_H, '--dump-dom', 'file://' + page]);
    const mm = /docH=(\d+) dmsans=(\d+)/.exec(stdout);
    if (mm && Number(mm[2]) > 0) return Number(mm[1]);
  }
  throw new Error('no docH with DM Sans loaded (check network access to Google Fonts)');
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async (_, slot) => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], slot); }
  }));
  return out;
}

// Text edits keep canvas.json and the board files in their own formatting.
function setCanvasH(text, file, h) {
  const key = JSON.stringify(file) + ': {';
  const at = text.indexOf(key);
  if (at < 0) throw new Error('canvas.json has no entry for ' + file);
  const end = text.indexOf('}', at);
  const entry = text.slice(at, end);
  if (!/"h": \d+/.test(entry)) throw new Error('canvas.json entry for ' + file + ' has no h');
  const next = entry.replace(/"h": \d+/, '"h": ' + h);
  const out = text.slice(0, at) + next + text.slice(end);
  if (JSON.parse(out).boards[file].h !== h) throw new Error('canvas.json h for ' + file + ' did not update');
  return out;
}
function setPreviewHeight(src, h, what) {
  const re = /("\$preview":\{[^}]*?"height":)(\d+)/;
  if (!re.test(src)) throw new Error('no $preview height in ' + what);
  return src.replace(re, (all, a) => a + h);
}
function setHintHeight(src, h, what) {
  const re = /(hint-size=")([^"]*)(")/;
  const m = re.exec(src);
  if (!m || !/\d+px$/.test(m[2])) throw new Error('no hint-size height in ' + what);
  return src.replace(re, (all, a, v, c) => a + v.replace(/\d+px$/, h + 'px') + c);
}
// Boards generated by build_member.py: board file -> part key (for example MemberC.dc.html -> C).
async function builtFromParts() {
  const src = await fs.readFile(path.join(CANVAS, 'build_member.py'), 'utf8');
  const m = /OUT\s*=\s*\{([^}]*)\}/.exec(src);
  const map = new Map();
  if (m) for (const p of m[1].matchAll(/'(\w+)'\s*:\s*'(\w+)'/g)) map.set(p[2] + '.dc.html', p[1]);
  return map;
}

// Computes every new file first, so a failure leaves the folder as it was; then writes them all.
async function applyWrites(results) {
  // With --grow, a board is written when any recorded height is too small, and every height becomes the largest of
  // the measured and recorded ones, so nothing shrinks.
  const tooSmall = (r) => r.measured > r.recorded || (r.preview != null && r.measured > r.preview) || (r.wrapper && r.hint != null && r.measured > r.hint);
  const changed = results.filter(stale).filter((r) => !grow || tooSmall(r))
    .map((r) => ({ ...r, measured: grow ? Math.max(r.measured, r.recorded, r.preview || 0, r.hint || 0) : r.measured }));
  if (!changed.length) { console.log('\nnothing to write: ' + (grow ? 'no board is taller than its recorded height' : 'every recorded height already matches')); return; }
  const parts = await builtFromParts();
  const next = new Map();
  const readText = async (file) => (next.has(file) ? next.get(file) : fs.readFile(file, 'utf8'));
  let canvasText = await fs.readFile(CANVAS_JSON, 'utf8');
  const partKeys = new Set();
  for (const r of changed) {
    canvasText = setCanvasH(canvasText, r.file, r.measured);
    if (parts.has(r.file)) {
      const partFile = path.join(CANVAS, 'parts', parts.get(r.file) + '.html');
      next.set(partFile, setPreviewHeight(await readText(partFile), r.measured, partFile));
      partKeys.add(parts.get(r.file));
    } else {
      const file = path.join(PROJECT, r.file);
      let src = setPreviewHeight(await readText(file), r.measured, r.file);
      if (r.wrapper) src = setHintHeight(src, r.measured, r.file);
      next.set(file, src);
    }
  }
  next.set(CANVAS_JSON, canvasText);
  for (const [file, text] of next) {
    await fs.writeFile(file, text);
    console.log('wrote ' + path.relative(path.dirname(CANVAS), file));
  }
  if (partKeys.size) {
    const built = await run('python3', ['build_member.py', '.'], { cwd: CANVAS });
    process.stdout.write(built.stdout);
    console.log('rebuilt the boards from parts: ' + [...partKeys].join(', '));
  }
}

async function main() {
  const ok = await run('/bin/sh', ['-c', 'command -v "$1" >/dev/null', 'sh', CHROME]).then(() => true, () => false);
  if (!ok) { console.error('Chrome not found at ' + CHROME + ' (set CHROME=/path/to/chrome)'); process.exit(1); }
  const canvas = JSON.parse(await fs.readFile(CANVAS_JSON, 'utf8'));
  const files = Object.keys(canvas.boards);
  if (only) { const bad = only.filter((f) => !files.includes(f)); if (bad.length) { console.error('not on the canvas: ' + bad.join(', ')); process.exit(2); } }
  const chosen = only ? files.filter((f) => only.includes(f)) : files;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sync-heights-'));
  try {
    // Measure a fresh build of the seven boards from parts, so a stale project file cannot skew a height.
    const copy = path.join(tmp, 'canvas');
    await fs.cp(CANVAS, copy, { recursive: true });
    await run('python3', ['build_member.py', '.'], { cwd: copy }).catch((e) => { throw new Error('build_member.py failed: ' + firstLine(e)); });
    const projectDir = path.join(copy, 'project');
    const plans = await Promise.all(chosen.map((f) => plan(f, projectDir)));
    const results = await mapLimit(plans, JOBS, async (p, slot) => {
      const meta = canvas.boards[p.file];
      const base = { ...p, width: meta.w, recorded: meta.h };
      try {
        return { ...base, measured: await measure(projectDir, p.target, p.props, meta.w, tmp, slot, p.file.replace(/\W/g, '_')) };
      } catch (e) {
        return { ...base, error: firstLine(e) };
      }
    });
    const rows = results.map((r) => {
      const via = r.wrapper ? '(' + r.target.replace('.dc.html', '') + ' ' + Object.entries(r.props).map(([k, v]) => k + '=' + v).join(' ') + ')' : '';
      const status = r.error ? 'error: ' + r.error : !stale(r) ? 'same'
        : r.measured !== r.recorded ? 'differs by ' + (r.measured - r.recorded) : 'canvas h is right, but $preview' + (r.wrapper ? ' or hint-size' : '') + ' is not';
      return [r.file, String(r.width), String(r.recorded), r.error ? '-' : String(r.measured), (status + ' ' + via).trim()];
    });
    const head = ['board', 'w', 'recorded h', 'measured h', 'status'];
    const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
    console.log(line(head));
    rows.forEach((r) => console.log(line(r)));
    const differ = results.filter(stale).length;
    const failed = results.filter((r) => r.error).length;
    console.log('\n' + results.length + ' boards, ' + differ + ' with a different height, ' + failed + ' not measured');
    if (write && failed) console.error('not writing: fix the boards that could not be measured, then run --write again');
    else if (write) await applyWrites(results);
    process.exitCode = failed ? 1 : 0;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
