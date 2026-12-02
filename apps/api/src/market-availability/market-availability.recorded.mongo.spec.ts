import type { Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { CountriesService } from 'src/countries/countries.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { MarketAvailabilityModule } from './market-availability.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6396 Part 3. What the market-availability routes answer, and which driver
 * commands they send, recorded on the code before its own models move behind
 * a port. The real module, a frozen clock (12:00 on 15 Nov 2026 in Bangkok),
 * stubbed admin guards. Steps share one database and run in order.
 *
 * Command arrays are sorted. `getView` and the summary read several
 * collections at once, so arrival order is not stable; the bytes of each
 * command are. Inserts drop `_id` (a fresh ObjectId). No `newRowsIn`: its
 * end-of-step find would land in this log.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const IN_WINDOW = new Date('2026-11-14T05:00:00.000Z');
const OLD = new Date('2020-01-01T00:00:00.000Z');

const WATCHED = new Set([
  'market_availability',
  'feerates',
  'legal_documents',
  'admin_regions',
  'admin_activity_events',
  'users',
  'withdraws',
  'countries',
]);

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };

function asHq(): void {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, RECORDED_HQ_ADMIN);
}

function asCountry(code: string): void {
  asHq();
  caller.scope = { kind: 'country', countryCodes: [code] };
}

function asEmptyAssignment(): void {
  asHq();
  caller.scope = { kind: 'region', regionIds: ['missing-region'] };
}

function asNoSub(): void {
  asHq();
  delete caller.sub;
}

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const patch = (body: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: '/admin/market-availability',
  body,
});

describeLocalMongo(
  'market availability routes, recorded before the port (#6396 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('connection is not ready');
    };
    const started = useRecordedApp('market-availability', baseMongoUri!, {
      modules: [AdminGuardAccountsModule, MarketAvailabilityModule],
      guards: [AuthAdminGuard, RolesGuard],
      user: caller,
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      mongo: { monitorCommands: true },
      effects: { commands: watchedCommands(() => connection(), WATCHED) },
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(async () => {
      const models = connection().models;
      const names = Object.values(models)
        .map((model) => `${model.modelName}:${model.collection.name}`)
        .sort();
      for (const required of [
        'FeeRate:feerates',
        'User:users',
        'Withdraw:withdraws',
      ]) {
        if (!names.includes(required)) {
          throw new Error(`Expected ${required}. Models: ${names.join(', ')}`);
        }
      }
      await connection()
        .collection('users')
        .insertMany([
          member('th-member', 'TH', false, IN_WINDOW),
          member('th-disabled', 'TH', true, IN_WINDOW),
          member('th-old', 'TH', false, OLD),
          member('vn-member', 'VN', false, IN_WINDOW),
          member('null-market', null, false, IN_WINDOW),
        ]);
      await connection()
        .collection('withdraws')
        .insertMany([
          withdraw('TH', 'pending', null),
          withdraw('VN', 'pending', null),
          withdraw('TH', 'pending', 'bbbbbbbbbbbbbbbbbbbbbbbb'),
          withdraw('TH', 'approved', null),
        ]);
    });

    async function step(
      name: string,
      request: RecordedRequest,
      prepare?: () => Promise<void>,
    ): Promise<void> {
      asHq();
      if (prepare) await prepare();
      await replay(name, request);
    }

    it('records every route answer', async () => {
      await step('01-get-empty', get('/admin/market-availability'));
      await step(
        '02-patch-market-invalid',
        patch({ market: '1', launched: true }),
      );
      await step('03-patch-empty', patch({ market: 'TH' }));
      await step(
        '04-patch-home-closed',
        patch({ market: 'TH', launched: false }),
      );
      await step(
        '05-patch-unknown-country',
        patch({ market: 'ZZ', launched: true }),
      );
      await step(
        '06-patch-vn-unpause-without-fee',
        patch({ market: 'VN', withdrawalsEnabled: true }),
        async () => {
          await connection()
            .collection('countries')
            .updateOne({ iso2: 'VN' }, { $set: { fee_lane: 'THB' } });
        },
      );
      await step(
        '07-patch-vn-unpause',
        patch({ market: 'VN', withdrawalsEnabled: true }),
        async () => {
          await connection()
            .collection('feerates')
            .insertOne({
              withdraw_regions: [
                {
                  id: 'vn-thb',
                  countryCode: 'VN',
                  currency: 'THB',
                  feeWithdraw: 0,
                  minimumWithdraw: 1,
                },
              ],
            });
        },
      );
      await step('08-get-after-write', get('/admin/market-availability'));
      await step(
        '09-patch-th-pause',
        patch({ market: 'TH', withdrawalsEnabled: false }),
      );
      await step('10-summary-hq', get('/admin/market-availability/summary'));
      await step(
        '11-summary-country-th',
        get('/admin/market-availability/summary'),
        async () => {
          asCountry('TH');
        },
      );
      await step(
        '12-summary-empty-assignment',
        get('/admin/market-availability/summary'),
        async () => {
          asEmptyAssignment();
        },
      );
      await step(
        '13-patch-out-of-scope',
        patch({ market: 'VN', launched: true }),
        async () => {
          asCountry('TH');
        },
      );
      await step(
        '14-summary-no-actor',
        get('/admin/market-availability/summary'),
        async () => {
          asNoSub();
        },
      );
      await step(
        '15-patch-hold-reason',
        patch({ market: 'TH', holdReason: 'Recorded hold' }),
      );
      await step(
        '16-patch-extra-field',
        patch({ market: 'TH', launched: true, extra: true }),
      );
    });
  },
);

function member(
  id: string,
  market: string | null,
  disabled: boolean,
  createdAt: Date,
): Record<string, unknown> {
  return {
    id_firebase: id,
    market,
    disabled,
    createdAt,
    updatedAt: createdAt,
  };
}

function withdraw(
  market: string,
  status: string,
  parentHex: string | null,
): Record<string, unknown> {
  return {
    market,
    status,
    parent_withdraw_id: parentHex ? parentHex : null,
    createdAt: IN_WINDOW,
    updatedAt: IN_WINDOW,
  };
}

const DROPPED = new Set([
  '$clusterTime',
  '$db',
  '$readPreference',
  'lsid',
  'txnNumber',
]);

function watchedCommands(
  connection: () => Connection,
  collections: ReadonlySet<string>,
): EffectSource {
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  return {
    begin() {
      seen.length = 0;
      const client = connection().getClient();
      if (listener) client.off('commandStarted', listener);
      listener = (event) => {
        if (event.commandName === 'getMore') return;
        const collection = collectionOf(event.commandName, event.command);
        if (!collections.has(collection)) return;
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(event.command).sort()) {
          if (DROPPED.has(key)) continue;
          kept[key] = plain(event.command[key]);
        }
        if (event.commandName === 'insert' && Array.isArray(kept.documents)) {
          kept.documents = kept.documents.map((document) => {
            if (!document || typeof document !== 'object') return document;
            const copy = { ...(document as Record<string, unknown>) };
            delete copy._id;
            return copy;
          });
        }
        seen.push(kept);
      };
      client.on('commandStarted', listener);
    },
    end() {
      const client = connection().getClient();
      if (listener) client.off('commandStarted', listener);
      listener = undefined;
      const out = seen.splice(0);
      out.sort(compareJson);
      return out;
    },
  };
}

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

function collectionOf(
  commandName: string,
  command: Record<string, unknown>,
): string {
  const named = command[commandName];
  if (typeof named === 'string') return named;
  for (const key of [
    'find',
    'insert',
    'update',
    'delete',
    'aggregate',
    'findAndModify',
    'count',
    'distinct',
  ]) {
    if (typeof command[key] === 'string') return command[key];
  }
  return '';
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function isObjectId(value: unknown): value is { toHexString: () => string } {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as { _bsontype?: string })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

function compareJson(left: unknown, right: unknown): number {
  const a = JSON.stringify(left);
  const b = JSON.stringify(right);
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
