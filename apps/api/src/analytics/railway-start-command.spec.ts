import fs from 'node:fs';
import path from 'node:path';

/**
 * Railway startCommand overrides Dockerfile CMD. It must keep the PostHog
 * OTLP bootstrap preload or tracing/logs kill-switches never arm.
 */
function readStartCommand(configFile: string): string {
  const raw = fs.readFileSync(
    path.join(__dirname, '../..', configFile),
    'utf8',
  );
  const config = JSON.parse(raw) as {
    deploy?: { startCommand?: string };
  };
  return config.deploy?.startCommand ?? '';
}

describe('railway.json > startCommand', () => {
  it('given api railway deploy config > then preloads tracing.bootstrap', () => {
    const start = readStartCommand('railway.json');
    expect(start).toMatch(/tracing\.bootstrap/);
    expect(start).toMatch(/-r|--require/);
  });

  it('given worker railway deploy config > then preloads tracing.bootstrap and boots dist/worker', () => {
    // The worker owns all cron/consumer work once the split is live — losing
    // the preload there silences exactly the telemetry that explains a
    // misbehaving scheduled job.
    const start = readStartCommand('railway.worker.json');
    expect(start).toMatch(/tracing\.bootstrap/);
    expect(start).toMatch(/-r|--require/);
    expect(start).toMatch(/dist\/worker/);
  });
});
