import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const API_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_ROOT, '../..');
const BOT_FX_VARIABLES = ['BOT_FX_ENABLED', 'BOT_FX_API_KEY'] as const;

describe('Bank of Thailand FX settings (#3097 D7)', () => {
  it('apps/api/.env.example lists each one blank', () => {
    const text = readFileSync(join(API_ROOT, '.env.example'), 'utf8');
    for (const name of BOT_FX_VARIABLES) {
      expect({ name, blank: new RegExp(`^${name}=$`, 'm').test(text) }).toEqual(
        {
          name,
          blank: true,
        },
      );
    }
  });

  it('the production template keeps them commented, so apply-secrets never ships a value', () => {
    const text = readFileSync(
      join(REPO_ROOT, '.env.railway.production.example'),
      'utf8',
    );
    for (const name of BOT_FX_VARIABLES) {
      expect({
        name,
        commented: new RegExp(`^# ${name}=$`, 'm').test(text),
        assigned: new RegExp(`^${name}=`, 'm').test(text),
      }).toEqual({ name, commented: true, assigned: false });
    }
  });

  it('the kill-switch runbook says the switch fails closed on the literal 1', () => {
    const runbook = readFileSync(
      join(REPO_ROOT, 'knowledge/delivery/kill-switches.md'),
      'utf8',
    );
    expect(runbook).toMatch(/BOT_FX_ENABLED[^|]*\|[^|]*fail-closed/i);
    expect(runbook).toMatch(/BOT_FX_ENABLED[\s\S]{0,400}?literal `1`/);
  });
});
