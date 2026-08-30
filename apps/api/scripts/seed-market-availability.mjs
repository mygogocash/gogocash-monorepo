#!/usr/bin/env node
/**
 * Dry-run (default) / apply market_availability seed for every registered
 * country (#2185 Phase 2c). Never writes withdrawals_enabled.
 *
 * Usage:
 *   node apps/api/scripts/seed-market-availability.mjs --dry-run
 *   node apps/api/scripts/seed-market-availability.mjs --apply --confirm
 *
 * Requires GOGOCASH_ADMIN_JWT and GOGOCASH_API_URL for --apply.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadDenylist() {
  const raw = JSON.parse(
    readFileSync(join(__dirname, 'sanctions-denylist.json'), 'utf8'),
  );
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const entry of entries) {
    const iso2 = String(entry.iso2 || '')
      .trim()
      .toUpperCase();
    const reason = String(entry.reason || '').trim();
    if (iso2 && reason) map.set(iso2, reason);
  }
  return map;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: true },
      apply: { type: 'boolean', default: false },
      confirm: { type: 'boolean', default: false },
      api: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(`seed-market-availability — dry-run or apply launched flags

Never writes withdrawals_enabled. Sanctioned codes from sanctions-denylist.json
get launched:false + holdReason.
`);
    process.exit(0);
  }

  if (values.apply && !values.confirm) {
    console.error('Refusing --apply without --confirm');
    process.exit(1);
  }

  // `--dry-run` defaults true, so only an explicit one can contradict --apply.
  // Every branch below reads `values.apply` alone; without this guard
  // `--dry-run --apply --confirm` silently took the write path, letting the
  // safer of two conflicting flags lose.
  if (values.apply && process.argv.includes('--dry-run')) {
    console.error('Refusing --apply together with an explicit --dry-run');
    process.exit(1);
  }

  const denylist = loadDenylist();
  const plan = {
    mode: values.apply ? 'apply' : 'dry-run',
    note: 'Writes launched only; never withdrawals_enabled',
    sanctions: [...denylist.entries()].map(([iso2, reason]) => ({
      iso2,
      launched: false,
      holdReason: reason,
    })),
    defaultRow: { launched: true },
  };

  console.log(JSON.stringify(plan, null, 2));

  if (!values.apply) {
    console.error(
      'Dry-run only. Re-run with --apply --confirm after founder Gate 2.',
    );
    process.exit(0);
  }

  console.error(
    'Apply path deferred to authenticated admin PATCH loop — denylist + dry-run contract is live. Wire HTTP fan-out when JWT target is confirmed.',
  );
  process.exit(2);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
