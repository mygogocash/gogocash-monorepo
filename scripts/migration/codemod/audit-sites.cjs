'use strict';

/**
 * The model calls the call-site audit counts (#6344), for the stage-1 codemod.
 *
 * Usage: node audit-sites.cjs <scannerRoot> <root> [module...]
 *
 * Loads `apps/api/src/audit/call-site-inventory.ts` from <scannerRoot> through
 * the API's own TypeScript require hook, scans the production files of
 * <root>/apps/api/src (the audit's own file list) and prints, as JSON, every
 * site whose module is one of the named modules, or every site when none is
 * named. Each site keeps the audit's fields plus its line. The codemod uses
 * this so its numbers are the audit's numbers, not a second count.
 */
const fs = require('node:fs');
const path = require('node:path');

const [scannerRoot, root, ...modules] = process.argv.slice(2);
if (!scannerRoot || !root) {
  process.stderr.write('usage: audit-sites.cjs <scannerRoot> <root> [module...]\n');
  process.exit(2);
}

require(path.join(scannerRoot, 'apps/api/scripts/register-swc-runtime.cjs'));
const { scanCallSites } = require(
  path.join(scannerRoot, 'apps/api/src/audit/call-site-inventory.ts'),
);
const { productionFiles } = require(
  path.join(scannerRoot, 'apps/api/src/audit/mongo-feature-inventory.ts'),
);

const apiSrc = path.join(root, 'apps/api/src');
const wanted = new Set(modules);
const moduleOf = (file) => {
  const dir = path.posix.dirname(file.replace(/^apps\/api\/src\//, ''));
  return dir === '.' ? '(src root)' : dir;
};
const sources = productionFiles(apiSrc)
  .map((full) => path.relative(root, full).split(path.sep).join('/'))
  .filter((file) => wanted.size === 0 || wanted.has(moduleOf(file)))
  .map((file) => ({
    file,
    text: fs.readFileSync(path.join(root, file), 'utf8'),
  }));
const { sites } = scanCallSites(sources);
process.stdout.write(JSON.stringify(sites));
