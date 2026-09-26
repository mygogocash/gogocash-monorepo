import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Every Play Integrity variable is documented where an operator looks, with no
 * value: unset IS the default (off), so a template can never switch it on.
 *
 * The production template carries them COMMENTED. scripts/railway-apply-secrets.sh
 * only applies keys it manages (railway-apply-secrets.test.mjs pins that every
 * uncommented template key is managed), and it does not manage these: they are
 * set by hand on the gogocash-api service, the same as
 * GOOGLE_APPLICATION_CREDENTIALS_JSON.
 */
const API_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_ROOT, '../..');

const PLAY_INTEGRITY_VARIABLES = [
  'PLAY_INTEGRITY_MODE',
  'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
  'PLAY_INTEGRITY_GCP_PROJECT_ID',
  'PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER',
  'PLAY_INTEGRITY_CERT_SHA256',
  'PLAY_INTEGRITY_BLOCK_SIGNALS',
  'PLAY_INTEGRITY_DECODE_TIMEOUT_MS',
] as const;

function variablesReadBySource(): string[] {
  const dir = __dirname;
  const names = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
    const src = readFileSync(join(dir, file), 'utf8');
    for (const match of src.matchAll(/\benv\.(PLAY_INTEGRITY_[A-Z0-9_]+)/g)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

describe('Play Integrity environment templates', () => {
  it('the list below is every PLAY_INTEGRITY_* variable the API reads', () => {
    expect(variablesReadBySource()).toEqual(
      [...PLAY_INTEGRITY_VARIABLES].sort(),
    );
  });

  it('apps/api/.env.example documents each one, blank (default off)', () => {
    const text = readFileSync(join(API_ROOT, '.env.example'), 'utf8');
    for (const name of PLAY_INTEGRITY_VARIABLES) {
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
    for (const name of PLAY_INTEGRITY_VARIABLES) {
      expect({
        name,
        commented: new RegExp(`^# ${name}=$`, 'm').test(text),
        assigned: new RegExp(`^${name}=`, 'm').test(text),
      }).toEqual({ name, commented: true, assigned: false });
    }
  });
});
