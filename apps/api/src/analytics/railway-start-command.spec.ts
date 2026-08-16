import fs from 'node:fs';
import path from 'node:path';

/**
 * Railway startCommand overrides Dockerfile CMD. It must keep the PostHog
 * OTLP bootstrap preload or tracing/logs kill-switches never arm.
 */
function readDeploy(configFile: string): {
  startCommand?: string;
  drainingSeconds?: number;
} {
  const raw = fs.readFileSync(
    path.join(__dirname, '../..', configFile),
    'utf8',
  );
  const config = JSON.parse(raw) as {
    deploy?: { startCommand?: string; drainingSeconds?: number };
  };
  return config.deploy ?? {};
}

function readStartCommand(configFile: string): string {
  return readDeploy(configFile).startCommand ?? '';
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

/**
 * Railway's drainingSeconds (SIGTERM -> SIGKILL buffer) DEFAULTS TO 0. Without
 * an explicit value the process can be killed the instant it is signalled, so
 * every graceful-shutdown path becomes decorative: TelemetryShutdownService
 * never exports the drain telemetry, AnalyticsService's PostHog flush never
 * lands, the GA4 buffer is dropped, and worker cron handlers are cut
 * mid-execution. Schema type is number (the docs example's "10" string is a
 * docs typo — a string fails validation and breaks the deploy).
 */
describe('railway deploy config > drain window', () => {
  it.each([['railway.json'], ['railway.worker.json']])(
    '%s sets a non-zero numeric drainingSeconds so shutdown hooks can finish',
    (configFile) => {
      const { drainingSeconds } = readDeploy(configFile);
      expect(typeof drainingSeconds).toBe('number');
      expect(drainingSeconds).toBeGreaterThan(0);
    },
  );
});
