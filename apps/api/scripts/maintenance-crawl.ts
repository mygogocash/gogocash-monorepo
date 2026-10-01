import { spawnSync } from 'node:child_process';

import { createApiRouteInventory } from '../src/audit/api-route-inventory';
import { crawlCustomerGets } from '../src/audit/maintenance-crawl';

/**
 * Maintenance rehearsal (#3040): with MAINTENANCE_MODE_ENABLED=1 on the target,
 * every customer GET must answer 2xx, a client error or 503 MAINTENANCE.
 * CRAWL_ORIGIN is localhost or the preview API (default http://localhost:3000);
 * CRAWL_MEMBER_TOKEN, a tagged synthetic member's token, is optional and read
 * from the environment only. Prints status counts and failing paths only.
 */
async function main(): Promise<void> {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) throw new Error('LOCAL_GIT_STATE_UNAVAILABLE');
  const inventory = await createApiRouteInventory(head.stdout.trim());
  const result = await crawlCustomerGets({
    inventory,
    origin: process.env.CRAWL_ORIGIN ?? 'http://localhost:3000',
    fetchImpl: (url, init) => fetch(url, init),
    memberToken: process.env.CRAWL_MEMBER_TOKEN,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.failures.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'UNEXPECTED_FAILURE';
  process.stderr.write(`maintenance-crawl failed: ${code}\n`);
  process.exitCode = 1;
});
