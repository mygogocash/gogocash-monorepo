import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { SOLANA_RAIL_CONFIG_NAMES } from './solana-rail-config';

/**
 * Every Solana rail variable (contract v0 §7.10) is documented where an
 * operator looks, with no value: unset IS the default, and the master switch
 * is opt-in, so a template can never turn the rail on.
 *
 * The production template carries them COMMENTED.
 * scripts/railway-apply-secrets.sh applies only the keys it manages
 * (railway-apply-secrets.test.mjs pins that every uncommented template key is
 * managed), and the rail's keys are set by hand per service until #3122.
 */
const API_ROOT = resolve(__dirname, '../../..');
const REPO_ROOT = resolve(API_ROOT, '../..');

function variablesReadBySource(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(__dirname)) {
    if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
    const src = readFileSync(join(__dirname, file), 'utf8');
    for (const match of src.matchAll(/\benv\.(SOLANA_[A-Z0-9_]+)/g)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

describe('Solana rail environment templates', () => {
  it('every SOLANA_* variable read as env.X is a §7.10 name', () => {
    const read = variablesReadBySource();
    expect(read.length).toBeGreaterThan(0);
    expect(
      read.filter(
        (name) =>
          !(SOLANA_RAIL_CONFIG_NAMES as readonly string[]).includes(name),
      ),
    ).toEqual([]);
  });

  it('apps/api/.env.example documents each one, blank (rail off)', () => {
    const text = readFileSync(join(API_ROOT, '.env.example'), 'utf8');
    for (const name of SOLANA_RAIL_CONFIG_NAMES) {
      expect({
        name,
        documented: new RegExp(`^${name}=$`, 'm').test(text),
      }).toEqual({ name, documented: true });
    }
  });

  it('the production template documents each one commented out, never assigned', () => {
    const text = readFileSync(
      join(REPO_ROOT, '.env.railway.production.example'),
      'utf8',
    );
    for (const name of SOLANA_RAIL_CONFIG_NAMES) {
      expect({
        name,
        commented: new RegExp(`^# ${name}=$`, 'm').test(text),
        assigned: new RegExp(`^${name}=`, 'm').test(text),
      }).toEqual({ name, commented: true, assigned: false });
    }
  });
});
