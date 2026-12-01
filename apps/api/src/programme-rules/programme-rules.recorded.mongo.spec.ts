import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import envConfig from 'src/config/env.config';
import { EmailService } from 'src/email/email.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { ProgrammeRulesModule } from './programme-rules.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * SchedulerHeartbeatWriter, pulled in through OpsAlertModule, reads
 * randomUUID when it is constructed. A fixed id keeps that construction
 * from minting a new value on every boot. The recordings do not watch the
 * ops-alert collections.
 */
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  let issued = 0;
  return {
    ...actual,
    randomUUID: () => {
      issued += 1;
      return `00000000-0000-4000-8000-${String(issued).padStart(12, '0')}`;
    },
  };
});

/**
 * ConfigModule.forRoot has to be global. OpsAlertModule imports ConfigModule
 * without forRoot, and its own comment says boot fails otherwise.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    ProgrammeRulesModule,
  ],
})
class ProgrammeRulesRecordedModule {}

/**
 * #6396 Part 3. What the programme-rules routes answer, and which driver
 * commands they send, recorded before the port. One database, steps in
 * order. The offer is inserted between the empty report and the report that
 * lists it. Command arrays are sorted because operator and partner reads run
 * together. Inserts drop `_id`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const OFFER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const MISSING_ID = '000000000000000000000001';
const NOW = new Date('2026-11-15T05:00:00.000Z');

const WATCHED = new Set([
  'programme_rules',
  'offers',
  'admin_regions',
  'admin_activity_events',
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

const RULES = {
  allowed_methods: ['content_sites'],
  prohibited_methods: ['email'],
  cashback: 'allowed' as const,
  source_url: 'https://partner.example/terms',
  checked_on: '2026-11-15',
  note: 'Account manager confirmed cashback in writing.',
};

const report = (): RecordedRequest => ({
  method: 'GET',
  path: '/admin/programme-rules/report',
});
const view = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/programme-rules/offer/${id}`,
});
const post = (id: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/admin/programme-rules/offer/${id}`,
  body,
});

describeLocalMongo(
  'programme rules routes, recorded before the port (#6396 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('connection is not ready');
    };
    const started = useRecordedApp('programme-rules', baseMongoUri!, {
      modules: [AdminGuardAccountsModule, ProgrammeRulesRecordedModule],
      guards: [AuthAdminGuard, RolesGuard],
      user: caller,
      providers: [[EmailService, { sendEmail: async () => ({ ok: true }) }]],
      env: {
        CRON_ENABLED: 'false',
        JWT_ADMIN_SECRET: 'recorded-secret',
        OPS_ALERT_EMAIL: 'ops@gogocash.test',
        ADMIN_APP_URL: 'https://admin.gogocash.test',
        EMAIL_LOGO_URL: 'https://media.gogocash.test/email/logo.png',
        PROGRAMME_RULES_ALERT_ENABLED: undefined,
      },
      mongo: { monitorCommands: true },
      effects: { commands: watchedCommands(() => connection(), WATCHED) },
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(() => {
      const models = connection().models;
      const names = Object.values(models)
        .map((model) => `${model.modelName}:${model.collection.name}`)
        .sort();
      for (const required of [
        'Offer:offers',
        'ProgrammeRulesRecord:programme_rules',
      ]) {
        if (!names.includes(required)) {
          throw new Error(`Expected ${required}. Models: ${names.join(', ')}`);
        }
      }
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
      await step('01-report-empty', report());
      await step('02-report-with-offer', report(), insertOffer);
      await step('03-view-missing', view(MISSING_ID));
      await step('04-view-invalid', view('not-an-id'));
      await step('05-view', view(OFFER_ID));
      await step('06-post-bad-body', post(OFFER_ID, { cashback: 'maybe' }));
      await step(
        '07-post-overlap',
        post(OFFER_ID, {
          ...RULES,
          prohibited_methods: ['content_sites'],
        }),
      );
      await step(
        '08-post-future-day',
        post(OFFER_ID, { ...RULES, checked_on: '2026-11-16' }),
      );
      await step(
        '09-post-cashback-both',
        post(OFFER_ID, {
          ...RULES,
          cashback: 'prohibited',
          allowed_methods: ['cashback'],
        }),
      );
      await step(
        '10-post-contradiction-short-note',
        post(OFFER_ID, { ...RULES, note: 'too short' }),
        insertPartnerTerms,
      );
      await step('11-post-allowed', post(OFFER_ID, RULES));
      await step('12-view-after', view(OFFER_ID));
      await step('13-post-again', post(OFFER_ID, RULES));
      await step('14-view-out-of-scope', view(OFFER_ID), async () => {
        asCountry('VN');
      });
      await step('15-post-out-of-scope', post(OFFER_ID, RULES), async () => {
        asCountry('VN');
      });
      await step('16-report-empty-assignment', report(), async () => {
        asEmptyAssignment();
      });
    });

    async function insertOffer(): Promise<void> {
      await connection()
        .collection('offers')
        .insertOne({
          _id: new Types.ObjectId(OFFER_ID),
          offer_id: 4242,
          merchant_id: 7,
          offer_name: 'Recorded Shop',
          source: 'involve',
          countries_iso: ['TH'],
          cashback_allowed: true,
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          createdAt: NOW,
          updatedAt: NOW,
        });
    }

    async function insertPartnerTerms(): Promise<void> {
      await connection()
        .collection('programme_rules')
        .insertOne({
          source: 'involve',
          programme_id: '4242',
          kind: 'partner_terms',
          sequence: 1,
          cashback: 'prohibited',
          allowed_methods: [],
          prohibited_methods: ['cashback'],
          terms_hash: 'a'.repeat(64),
          terms_text: 'Prohibited: cashback',
          parse_status: 'parsed',
          recorded_at: NOW,
          programme_name: 'Recorded Shop',
        });
    }
  },
);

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
