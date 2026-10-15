import { Logger } from '@nestjs/common';

import {
  MigrationWriteFenceError,
  parseLegacyWriteFence,
} from './migration-write-fence';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The W1 boot writers the write fence gates, keyed by their freeze-manifest
 * key, with the collection each one writes. A later wave adds its boot writers
 * here together with their collections in FENCEABLE_COLLECTIONS.
 */
export const GATED_BOOT_WRITERS = {
  'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit':
    'admin_regions',
  'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap':
    'market_app_chrome',
  'countries/countries.service.ts#CountriesService.onApplicationBootstrap':
    'countries',
  'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap':
    'landingrailconfigs',
} as const;

export type GatedBootWriter = keyof typeof GATED_BOOT_WRITERS;

const bootWriterLogger = new Logger('MigrationWriteFence');

/**
 * Whether a boot writer's collection is fenced, and how. Only a valid
 * configuration that lists the writer's collection counts: MODE=off, a list
 * without a mode and every other writer's collection all let the write run.
 */
export function bootWriterFenceDecision(
  writer: GatedBootWriter,
  env: Env = process.env,
): 'skip' | 'report' | 'write' {
  const settings = parseLegacyWriteFence(env);
  if (
    settings.problems.length > 0 ||
    !settings.collections.includes(GATED_BOOT_WRITERS[writer])
  ) {
    return 'write';
  }
  if (settings.mode === 'enforce') return 'skip';
  if (settings.mode === 'report') return 'report';
  return 'write';
}

/**
 * The first statement of a gated boot writer. Under enforce it logs the skip
 * and returns true, so the writer returns before any write. Under report it
 * logs the allowed line and returns false. Otherwise it returns false silently.
 */
export function skipFencedBootWrite(
  writer: GatedBootWriter,
  env: Env = process.env,
): boolean {
  const decision = bootWriterFenceDecision(writer, env);
  if (decision === 'skip') {
    logBootWriterSkipped(writer, 'enforce');
    return true;
  }
  if (decision === 'report') {
    bootWriterLogger.log(
      `write-fence boot-writer allowed writer=${writer} collection=${GATED_BOOT_WRITERS[writer]} mode=report`,
    );
  }
  return false;
}

/**
 * Classifies a boot-writer failure on a fenced collection, or returns null.
 * Only a listed collection counts, in any mode, so MODE=off with the collection
 * listed still tolerates a role refused by the G6 role fence. A fence refusal
 * and a Mongo authorisation refusal (code 13) are the two that skip the seed.
 */
export function bootWriteRefusal(
  error: unknown,
  writer: GatedBootWriter,
  env: Env = process.env,
): 'enforce' | 'unauthorized' | null {
  const settings = parseLegacyWriteFence(env);
  if (
    settings.problems.length > 0 ||
    !settings.collections.includes(GATED_BOOT_WRITERS[writer])
  ) {
    return null;
  }
  if (error instanceof MigrationWriteFenceError) return 'enforce';
  if (
    typeof error === 'object' &&
    error !== null &&
    ((error as { code?: unknown }).code === 13 ||
      (error as { codeName?: unknown }).codeName === 'Unauthorized')
  ) {
    return 'unauthorized';
  }
  return null;
}

/** One warn line for a boot writer that skipped its write. */
export function logBootWriterSkipped(
  writer: GatedBootWriter,
  reason: 'enforce' | 'unauthorized',
): void {
  bootWriterLogger.warn(
    `write-fence boot-writer skipped writer=${writer} collection=${GATED_BOOT_WRITERS[writer]} reason=${reason}`,
  );
}
