import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API_DIR = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_DIR, '../..');
const DOCKERFILE = resolve(API_DIR, 'Dockerfile');
const PACKAGE_JSON = resolve(API_DIR, 'package.json');
const ANALYTICS_SERVICE = resolve(
  API_DIR,
  'src/analytics/analytics.service.ts',
);
const ANALYTICS_SCHEMA_INDEX = resolve(
  REPO_ROOT,
  'packages/analytics-schema/src/index.ts',
);

describe('API runtime workspace packaging', () => {
  it('ships packages/ when analytics loads a workspace value at runtime', () => {
    const analyticsSource = readFileSync(ANALYTICS_SERVICE, 'utf8');
    const stages = readFileSync(DOCKERFILE, 'utf8').split(/^FROM /m);
    const runtimeStage = stages[stages.length - 1];

    // Prove the runtime workspace import exists without pinning exact whitespace/order.
    expect(analyticsSource).toMatch(
      /import\s*\{(?:[^}]*\bEVENT_ROUTING_POLICY\b[^}]*\bEventName\b|[^}]*\bEventName\b[^}]*\bEVENT_ROUTING_POLICY\b)[^}]*\}\s*from\s*['"]@gogocash\/analytics-schema['"]/s,
    );
    expect(runtimeStage).toMatch(
      /COPY --from=build \/app\/packages \.\/packages/,
    );
  });

  it('declares the runtime-imported workspace package as a dependency', () => {
    const manifest = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(manifest.dependencies?.['@gogocash/analytics-schema']).toBe('0.1.0');
    expect(
      manifest.devDependencies?.['@gogocash/analytics-schema'],
    ).toBeUndefined();
  });

  it('given Node strip-types import of analytics-schema > then consent and bands resolve', () => {
    // Production boots with `node dist/main` against JIT TypeScript workspace
    // packages. Extensionless relative re-exports crash before healthcheck.
    const script = `
      import {
        EVENT_ROUTING_POLICY,
        amountBand,
        normalizeConsentPurpose,
      } from ${JSON.stringify(ANALYTICS_SCHEMA_INDEX)};
      if (typeof EVENT_ROUTING_POLICY.page_view === 'undefined') {
        throw new Error('EVENT_ROUTING_POLICY missing page_view');
      }
      if (amountBand(250) !== '100-500') {
        throw new Error('amountBand failed');
      }
      if (normalizeConsentPurpose('ANALYTICS_TRACKING') !== 'product_analytics') {
        throw new Error('normalizeConsentPurpose failed');
      }
      console.log('runtime-ok');
    `;

    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--input-type=module', '-e', script],
      {
        encoding: 'utf8',
        env: { ...process.env, NODE_NO_WARNINGS: '1' },
      },
    );

    if (result.status !== 0) {
      throw new Error(
        result.stderr || result.stdout || 'strip-types import failed',
      );
    }
    expect(result.stdout).toContain('runtime-ok');
  });
});
