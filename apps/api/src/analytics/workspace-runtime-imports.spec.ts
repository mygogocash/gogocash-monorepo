import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API_DIR = resolve(__dirname, '../..');
const DOCKERFILE = resolve(API_DIR, 'Dockerfile');
const PACKAGE_JSON = resolve(API_DIR, 'package.json');
const ANALYTICS_SERVICE = resolve(
  API_DIR,
  'src/analytics/analytics.service.ts',
);

describe('API runtime workspace packaging', () => {
  it('ships packages/ when analytics loads a workspace value at runtime', () => {
    const analyticsSource = readFileSync(ANALYTICS_SERVICE, 'utf8');
    const stages = readFileSync(DOCKERFILE, 'utf8').split(/^FROM /m);
    const runtimeStage = stages[stages.length - 1];

    expect(analyticsSource).toContain(
      "EVENT_ROUTING_POLICY,\n  type EventName,\n} from '@gogocash/analytics-schema'",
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
});
