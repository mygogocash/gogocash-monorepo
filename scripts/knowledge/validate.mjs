// Structural validator for the knowledge/ OKF tree. Exits 1 on any error.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { checkConcept, checkResource } from './rules.mjs';
import { findRelativeLinks } from './links.mjs';
import { readTree } from './tree.mjs';

const ROOT = 'knowledge';
const errors = [];

let concepts;
try {
  concepts = await readTree(ROOT);
} catch (err) {
  console.error(`[knowledge] ${err.message}`);
  process.exit(1);
}

if (concepts.length === 0) {
  console.error(`[knowledge] no concepts found under ${ROOT}/`);
  process.exit(1);
}

for (const { file, data, body } of concepts) {
  errors.push(...checkConcept(file, data));
  errors.push(...checkResource(file, data));
  for (const target of findRelativeLinks(body)) {
    const resolved = path.resolve(path.dirname(file), target.split('#')[0]);
    if (!existsSync(resolved)) {
      errors.push(`${file}: broken link "${target}"`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`[knowledge] ${error}`);
  console.error(`[knowledge] ${errors.length} error(s) in ${concepts.length} concept(s)`);
  process.exit(1);
}

console.log(`[knowledge] ${concepts.length} concepts OK`);
