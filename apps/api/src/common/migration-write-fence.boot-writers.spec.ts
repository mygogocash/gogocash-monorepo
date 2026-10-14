import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';

import { AdminRegionSchema } from '../admin/scope/admin-region.schema';
import { AppChromeEntrySchema } from '../app-chrome/schemas/app-chrome.schema';
import { CountryEntrySchema } from '../countries/schemas/country.schema';
import { LandingRailConfigSchema } from '../offer/schemas/landing-rail-config.schema';
import {
  FENCEABLE_COLLECTIONS,
  MigrationWriteFenceError,
} from './migration-write-fence';
import {
  GATED_BOOT_WRITERS,
  bootWriteRefusal,
  bootWriterFenceDecision,
  logBootWriterSkipped,
  skipFencedBootWrite,
} from './migration-write-fence.boot-writers';

const REPO_ROOT = resolve(__dirname, '../../../..');

const ADMIN_SCOPE =
  'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit';
const APP_CHROME =
  'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap';
const COUNTRIES =
  'countries/countries.service.ts#CountriesService.onApplicationBootstrap';
const LANDING_RAIL =
  'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap';

/**
 * The other data-write boot hooks. None of their collections is fenceable, so
 * a fence cannot reach them. A new data-write hook fails the manifest test
 * below until it is classified here or in GATED_BOOT_WRITERS.
 */
const UNGATED_BOOT_WRITERS: Readonly<Record<string, readonly string[]>> = {
  'admin/roles/admin-role.service.ts#AdminRoleService.onModuleInit': [
    'admin_roles',
  ],
  'fx/fx-rate-store.service.ts#FxRateStoreService.onModuleInit': [
    'fx_rate_snapshots',
  ],
  'ops-alert/scheduler-heartbeat.writer.ts#SchedulerHeartbeatWriter.onApplicationBootstrap':
    ['scheduler_heartbeats'],
  'point/referral-programme.service.ts#ReferralProgrammeService.onModuleInit': [
    'referralprogrammes',
  ],
  'product-access/product-access.service.ts#ProductAccessService.onApplicationBootstrap':
    ['product_access', 'product_access_grants'],
  'withdraw/solana/solana-rail-status.service.ts#SolanaRailStatusService.onApplicationBootstrap':
    ['solana_rail_state'],
  'withdraw/stablecoin-withdraw-fee.seed.ts#StablecoinWithdrawFeeSeed.onApplicationBootstrap':
    ['feerates'],
};

function dataWriteHooks(): string[] {
  const manifest = JSON.parse(
    readFileSync(
      resolve(REPO_ROOT, 'docs/migration/freeze-manifest.json'),
      'utf8',
    ),
  ) as { lifecycle_hooks: Array<{ key: string; classification: string }> };
  return manifest.lifecycle_hooks
    .filter((hook) => hook.classification === 'data-write')
    .map((hook) => hook.key);
}

function loggedText(spy: jest.SpyInstance): string[] {
  return spy.mock.calls.map(([message]) => String(message));
}

describe('migration-write-fence boot writers: the classification', () => {
  it('given the freeze manifest > then every GATED_BOOT_WRITERS key is a data-write lifecycle hook', () => {
    const hooks = dataWriteHooks();
    for (const key of Object.keys(GATED_BOOT_WRITERS)) {
      expect(hooks).toContain(key);
    }
  });

  it('given the freeze manifest > then its data-write hooks are the gated keys plus the ungated ones, and each ungated writer owns a non-fenceable collection', () => {
    expect([...dataWriteHooks()].sort()).toEqual(
      [
        ...Object.keys(GATED_BOOT_WRITERS),
        ...Object.keys(UNGATED_BOOT_WRITERS),
      ].sort(),
    );
    for (const collections of Object.values(UNGATED_BOOT_WRITERS)) {
      for (const name of collections) {
        expect(FENCEABLE_COLLECTIONS).not.toContain(name);
        const contract = JSON.parse(
          readFileSync(
            resolve(REPO_ROOT, 'packages/db/contracts/code', `${name}.json`),
            'utf8',
          ),
        ) as { namespace?: { collection?: string } };
        expect(contract.namespace?.collection).toBe(name);
      }
    }
  });

  it('given the four gated schemas > then each names its registry collection', () => {
    expect(AdminRegionSchema.get('collection')).toBe(
      GATED_BOOT_WRITERS[ADMIN_SCOPE],
    );
    expect(AppChromeEntrySchema.get('collection')).toBe(
      GATED_BOOT_WRITERS[APP_CHROME],
    );
    expect(CountryEntrySchema.get('collection')).toBe(
      GATED_BOOT_WRITERS[COUNTRIES],
    );
    expect(LandingRailConfigSchema.get('collection')).toBe(
      GATED_BOOT_WRITERS[LANDING_RAIL],
    );
  });
});

describe('migration-write-fence boot writers: the decision', () => {
  it.each<[string, Record<string, string>, string]>([
    ['unset', {}, 'write'],
    [
      'MODE=off with the collection listed',
      { LEGACY_WRITE_FENCE: 'admin_regions', LEGACY_WRITE_FENCE_MODE: 'off' },
      'write',
    ],
    [
      'report with the collection listed',
      {
        LEGACY_WRITE_FENCE: 'admin_regions',
        LEGACY_WRITE_FENCE_MODE: 'report',
      },
      'report',
    ],
    [
      'enforce with the collection listed',
      {
        LEGACY_WRITE_FENCE: 'admin_regions',
        LEGACY_WRITE_FENCE_MODE: 'enforce',
      },
      'skip',
    ],
    [
      'enforce on another collection only',
      { LEGACY_WRITE_FENCE: 'countries', LEGACY_WRITE_FENCE_MODE: 'enforce' },
      'write',
    ],
    [
      'a list without a mode (unreachable in a real boot)',
      { LEGACY_WRITE_FENCE: 'admin_regions' },
      'write',
    ],
  ])(
    'given %s > then the AdminScope writer decides %s',
    (_label, env, decision) => {
      expect(bootWriterFenceDecision(ADMIN_SCOPE, env)).toBe(decision);
    },
  );

  it('skipFencedBootWrite > given report > then logs the allowed line and lets the write run', () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const skipped = skipFencedBootWrite(ADMIN_SCOPE, {
      LEGACY_WRITE_FENCE: 'admin_regions',
      LEGACY_WRITE_FENCE_MODE: 'report',
    });
    expect(skipped).toBe(false);
    expect(loggedText(log)).toContain(
      `write-fence boot-writer allowed writer=${ADMIN_SCOPE} collection=admin_regions mode=report`,
    );
    log.mockRestore();
  });

  it('skipFencedBootWrite > given enforce > then logs the skipped line (warn) and skips the write', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const skipped = skipFencedBootWrite(ADMIN_SCOPE, {
      LEGACY_WRITE_FENCE: 'admin_regions',
      LEGACY_WRITE_FENCE_MODE: 'enforce',
    });
    expect(skipped).toBe(true);
    expect(loggedText(warn)).toContain(
      `write-fence boot-writer skipped writer=${ADMIN_SCOPE} collection=admin_regions reason=enforce`,
    );
    warn.mockRestore();
  });

  it('logBootWriterSkipped > given a reason > then logs the skipped line with that reason', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    logBootWriterSkipped(ADMIN_SCOPE, 'unauthorized');
    expect(loggedText(warn)).toContain(
      `write-fence boot-writer skipped writer=${ADMIN_SCOPE} collection=admin_regions reason=unauthorized`,
    );
    warn.mockRestore();
  });
});

describe('migration-write-fence boot writers: refusals in the catch path', () => {
  const listedUnderOff = {
    LEGACY_WRITE_FENCE: 'admin_regions',
    LEGACY_WRITE_FENCE_MODE: 'off',
  };
  const unauthorizedByCode = Object.assign(new Error('not authorized'), {
    code: 13,
  });
  const unauthorizedByName = Object.assign(new Error('not authorized'), {
    codeName: 'Unauthorized',
  });
  const duplicateKey = Object.assign(new Error('E11000'), { code: 11000 });

  it.each<[string, unknown, string | null]>([
    ['a code 13 refusal', unauthorizedByCode, 'unauthorized'],
    ['a codeName Unauthorized refusal', unauthorizedByName, 'unauthorized'],
    [
      'a fence refusal',
      new MigrationWriteFenceError('admin_regions', 'updateOne'),
      'enforce',
    ],
    ['a duplicate-key error', duplicateKey, null],
    ['a plain error', new Error('boom'), null],
  ])(
    'given admin_regions listed under MODE=off > then %s gives %s',
    (_label, error, refusal) => {
      expect(bootWriteRefusal(error, ADMIN_SCOPE, listedUnderOff)).toBe(
        refusal,
      );
    },
  );

  it('given both variables unset > then a code 13 refusal is not treated as a skip', () => {
    expect(bootWriteRefusal(unauthorizedByCode, ADMIN_SCOPE, {})).toBeNull();
  });

  it('given only countries listed > then a code 13 refusal for admin_regions is not treated as a skip', () => {
    expect(
      bootWriteRefusal(unauthorizedByCode, ADMIN_SCOPE, {
        LEGACY_WRITE_FENCE: 'countries',
        LEGACY_WRITE_FENCE_MODE: 'off',
      }),
    ).toBeNull();
  });
});
