import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  OUTBOUND_CALLS_MARKDOWN_PATH,
  OUTBOUND_CALL_TABLE,
  renderOutboundCallsMarkdown,
} from '../src/audit/outbound-call-inventory';
import { scanOutboundReachInTransactions } from '../src/audit/outbound-call-reach';

/**
 * Rewrites `docs/migration/outbound-calls.md` from the table (#6345).
 * Run: `npm run audit:outbound-calls -w gogocash-api`.
 * It reads no database and makes no call.
 */
function main(): void {
  mkdirSync(path.dirname(OUTBOUND_CALLS_MARKDOWN_PATH), { recursive: true });
  writeFileSync(
    OUTBOUND_CALLS_MARKDOWN_PATH,
    renderOutboundCallsMarkdown(scanOutboundReachInTransactions()),
  );
  process.stdout.write(
    `outbound calls: ${Object.keys(OUTBOUND_CALL_TABLE).length} files written to docs/migration/outbound-calls.md\n`,
  );
}

main();
