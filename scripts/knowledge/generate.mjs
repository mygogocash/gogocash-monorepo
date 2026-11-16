// Generates AGENTS.md and CLAUDE.md from the knowledge/ tree.
//
//   node scripts/knowledge/generate.mjs           write both
//   node scripts/knowledge/generate.mjs --check   exit 1 if either has drifted
//   node scripts/knowledge/generate.mjs --out DIR write to DIR instead (preview)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { readTree } from './tree.mjs';
import { agentsMdHeadError, renderAgentsMd } from './render.mjs';
import { renderClaudeMd } from './renderClaude.mjs';

const argv = process.argv.slice(2);
const check = argv.includes('--check');
const outIndex = argv.indexOf('--out');
const outDir = outIndex === -1 ? '.' : argv[outIndex + 1];

if (outIndex !== -1 && !outDir) {
  console.error('[knowledge] --out requires a directory');
  process.exit(1);
}

const concepts = await readTree('knowledge');

const targets = [
  { name: 'AGENTS.md', content: renderAgentsMd(concepts) },
  { name: 'CLAUDE.md', content: renderClaudeMd(concepts) },
];

const headError = agentsMdHeadError(targets[0].content);
if (headError) {
  console.error(`[knowledge] ${headError}`);
  process.exit(1);
}

if (check) {
  const drifted = [];
  for (const { name, content } of targets) {
    const current = await readFile(name, 'utf8').catch(() => '');
    if (current !== content) drifted.push(name);
  }
  if (drifted.length > 0) {
    console.error(`[knowledge] out of date with knowledge/: ${drifted.join(', ')}`);
    console.error('[knowledge] Run: npm run knowledge:generate');
    process.exit(1);
  }
  console.log(`[knowledge] AGENTS.md and CLAUDE.md are up to date`);
  process.exit(0);
}

if (outDir !== '.') await mkdir(outDir, { recursive: true });

for (const { name, content } of targets) {
  const destination = path.join(outDir, name);
  await writeFile(destination, content, 'utf8');
  console.log(`[knowledge] wrote ${destination} (${content.length} bytes)`);
}
