import fs from 'node:fs';
import path from 'node:path';

/**
 * Railway startCommand overrides Dockerfile CMD. It must keep the PostHog
 * OTLP bootstrap preload or tracing/logs kill-switches never arm.
 */
describe('railway.json > startCommand', () => {
  it('given api railway deploy config > then preloads tracing.bootstrap', () => {
    const raw = fs.readFileSync(
      path.join(__dirname, '../../railway.json'),
      'utf8',
    );
    const config = JSON.parse(raw) as {
      deploy?: { startCommand?: string };
    };
    const start = config.deploy?.startCommand ?? '';
    expect(start).toMatch(/tracing\.bootstrap/);
    expect(start).toMatch(/-r|--require/);
  });
});
