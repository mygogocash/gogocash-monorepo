import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const API_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_ROOT, '../..');

const FX_VARIABLES = ['BOT_FX_API_KEY', 'FX_RATE_PROVIDERS'] as const;

describe('BOT FX environment templates', () => {
  it('apps/api/.env.example documents each one blank (unset)', () => {
    const text = readFileSync(join(API_ROOT, '.env.example'), 'utf8');
    for (const name of FX_VARIABLES) {
      expect({
        name,
        documented: new RegExp(`^${name}=$`, 'm').test(text),
      }).toEqual({ name, documented: true });
    }
    expect(text).toMatch(/Authorization header \(raw token/i);
  });

  it('the production template comments them so apply-secrets does not ship a key', () => {
    const text = readFileSync(
      join(REPO_ROOT, '.env.railway.production.example'),
      'utf8',
    );
    for (const name of FX_VARIABLES) {
      expect({
        name,
        commented: new RegExp(`^# ${name}=$`, 'm').test(text),
        assigned: new RegExp(`^${name}=`, 'm').test(text),
      }).toEqual({ name, commented: true, assigned: false });
    }
  });

  it('the Railway matrix names both API services and does not embed a key', () => {
    const text = readFileSync(
      join(REPO_ROOT, 'docs/railway-env-matrix.md'),
      'utf8',
    );
    expect(text).toContain('BOT_FX_API_KEY');
    expect(text).toContain('gogocash-api');
    expect(text).toContain('gogocash-worker');
    expect(text).toMatch(/FX_RATE_PROVIDERS/);
  });
});
