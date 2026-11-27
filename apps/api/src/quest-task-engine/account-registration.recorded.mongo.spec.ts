import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import { resolveMarketAvailability } from '@gogocash/contracts';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAccountRegistrationAdapter } from './account-registration.mongo.adapter';
import {
  AccountRegistrationService,
  type VerifiedRegistrationInput,
  type VerifiedRegistrationResult,
} from './account-registration.service';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from 'src/legal-documents/schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from 'src/legal-documents/schemas/terms-decision.schema';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * #6403 Part 4. What `registerVerified` returns, warns and writes today,
 * before `account-registration.service.ts` moves behind the data-access
 * layer. Recorded on a real replica set (`npm run test:mongo`).
 *
 * The referral-code generator is pinned to `PINNED`. `crypto.randomInt`
 * would make the post-commit allocation unreproducible. The allocation
 * call itself still runs; referral, withdraw, rewards and auto-pick
 * files are not edited.
 *
 * Collaborators that are not this file's model calls are stubs: market
 * availability, the task-v2 readiness gate, and the revision fence. Their
 * own queries belong to those services. The fence stub records that it
 * was asked, and it writes nothing.
 *
 * Each step resets `Types.ObjectId` (`PROCESS_UNIQUE` and `index`) and
 * passes a fixed `_id`, so a minted id cannot drift between record and
 * replay. Driver commands drop `lsid`, `txnNumber` and `$db`. Insert
 * `_id`s stay. A commit or abort is its own command. The clock starts at
 * 12:00 on 21 Nov 2026 in Bangkok, and each step runs as many minutes
 * later as its number.
 */
jest.mock('src/common/referral-code', () => {
  const actual = jest.requireActual('src/common/referral-code');
  return {
    ...actual,
    generateReferralCode: () => 'PINNED',
  };
});

const FROZEN = new Date('2026-11-21T05:00:00.000Z');
const OCCURRED = FROZEN;
const ACCEPTED = new Date('2026-08-02T00:00:00.000Z');
const SHA = 'a'.repeat(64);
const SHA_OTHER = 'b'.repeat(64);
const USERS = 'users';
const TERMS = 'terms_acceptances';
const DECISIONS = 'terms_decisions';
const TRANSITIONS = 'quest_account_transitions';
const OUTBOX = 'quest_outbox';
const POINTS = 'points';
const STORED = [USERS, TERMS, DECISIONS, TRANSITIONS, OUTBOX, POINTS];
const WATCHED = [
  ...STORED,
  'users_down',
  'terms_acceptances_down',
  'terms_decisions_down',
  'quest_account_transitions_down',
  'quest_outbox_down',
];

const FIXED_PREFIX = '6403000000000000000000';
/** Bytes of `Types.ObjectId.PROCESS_UNIQUE` below, so a client-minted id stays. */
const PINNED_UNIQUE = '0604000301';
const generatedLabels = new Map<string, string>();
/** A two-at-once step names pinned ids, because a retry moves the counter. */
let labelPinnedIds = false;

const IDS = {
  decoy: new Types.ObjectId('6403000000000000000000d1'),
  member: new Types.ObjectId('6403000000000000000000a1'),
  other: new Types.ObjectId('6403000000000000000000a2'),
  kept: new Types.ObjectId('6403000000000000000000d2'),
  closed: new Types.ObjectId('6403000000000000000000d3'),
  emailOwner: new Types.ObjectId('6403000000000000000000a3'),
  mobileOwner: new Types.ObjectId('6403000000000000000000a4'),
  second: new Types.ObjectId('6403000000000000000000a5'),
  /** A second member. No step writes this id. */
  stranger: new Types.ObjectId('6403000000000000000000b1'),
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type HookLog = {
  notify: unknown[];
  analytics: unknown[];
  fence: string[];
};

function pinObjectIds(): void {
  const objectId = Types.ObjectId as typeof Types.ObjectId & {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 3, 1]);
  objectId.index = 0;
  generatedLabels.clear();
  labelPinnedIds = false;
}

/**
 * An upsert lets the server mint `_id`. That clock is not the frozen one, so
 * the recording names it `generated-<n>` in the order the step first shows it.
 * An id this spec chose, or one minted from the pinned counter, stays.
 */
function labelOid(hex: string): string {
  if (hex.startsWith(FIXED_PREFIX)) return hex;
  // A two-at-once retry mints an extra id, so the winner's counter moves.
  // Name those pinned ids in first-seen order. A step that runs alone keeps
  // the hex, because nothing else consumes the counter.
  if (hex.includes(PINNED_UNIQUE) && !labelPinnedIds) return hex;
  let label = generatedLabels.get(hex);
  if (!label) {
    const kind = hex.includes(PINNED_UNIQUE) ? 'pinned' : 'generated';
    label = `${kind}-${generatedLabels.size + 1}`;
    generatedLabels.set(hex, label);
  }
  return label;
}

function plainValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plainValue);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plainValue(inner);
    }
    return out;
  }
  return value;
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function summarizeKeepingIds(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return command.documents.map((entry) => ({
      op: 'insert',
      collection: command.insert,
      document: plainValue(entry),
    }));
  }
  return summarizeMongoCommand(commandName, command);
}

describeLocalMongo(
  'quest registration Part 4, recorded before the port (#6403)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let database = '';
    let users: Model<User>;
    let points: Model<Point>;
    let transitions: Model<QuestAccountTransition>;
    let outbox: Model<QuestOutbox>;
    let terms: Model<TermsAcceptance>;
    let decisions: Model<TermsDecision>;
    let usersDown: Model<User>;
    let termsDown: Model<TermsAcceptance>;
    let decisionsDown: Model<TermsDecision>;
    let transitionsDown: Model<QuestAccountTransition>;
    let outboxDown: Model<QuestOutbox>;
    const hooks: HookLog = { notify: [], analytics: [], fence: [] };
    let sortCommands = false;

    const commandLog = (): EffectSource => {
      const seen: Array<Record<string, unknown>> = [];
      let listener:
        | ((event: {
            commandName: string;
            command: Record<string, unknown>;
          }) => void)
        | undefined;
      const client = () => connection.getClient();
      return {
        begin() {
          seen.length = 0;
          if (listener) client().off('commandStarted', listener);
          listener = (event) => {
            const command = event.command;
            if (
              event.commandName === 'commitTransaction' ||
              event.commandName === 'abortTransaction'
            ) {
              seen.push({ op: event.commandName });
              return;
            }
            if (
              event.commandName === 'hello' ||
              event.commandName === 'endSessions' ||
              event.commandName === 'saslStart' ||
              event.commandName === 'ping'
            ) {
              return;
            }
            const wire = onTheWire(command);
            for (const row of summarizeKeepingIds(event.commandName, wire)) {
              const summary = row as Record<string, unknown>;
              if (
                summary.op === 'find' &&
                JSON.stringify(summary.filter) === '{}' &&
                JSON.stringify(summary.sort) === '{"_id":1}'
              ) {
                continue;
              }
              const collection = summary.collection;
              if (
                typeof collection === 'string' &&
                WATCHED.includes(collection)
              ) {
                seen.push({ ...summary, session: sessionOf(command) });
              }
            }
          };
          client().on('commandStarted', listener);
        },
        end() {
          if (listener) {
            client().off('commandStarted', listener);
            listener = undefined;
          }
          const rows = seen.splice(0);
          if (sortCommands) {
            return [
              {
                op: 'race',
                note: 'retries vary; the answers and rows are the outcome',
              },
            ];
          }
          return rows;
        },
      };
    };

    const warnings = (): EffectSource => {
      let spy: jest.SpyInstance | undefined;
      return {
        begin() {
          spy?.mockRestore();
          spy = jest
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);
        },
        end() {
          const lines = (spy?.mock.calls ?? []).map((call) =>
            call.map((part) => String(part)),
          );
          spy?.mockRestore();
          spy = undefined;
          return lines;
        },
      };
    };

    /**
     * The rows of `inner`, each with its keys in one order. An upsert lets
     * the server lay out the row it creates, and it puts the filter's fields
     * forward or backward from one call to the next. The replay compares
     * without regard to key order, but two recordings of the same code would
     * differ in their bytes.
     */
    function withSortedRowKeys(inner: EffectSource): EffectSource {
      return {
        begin: () => inner.begin(),
        end: async () =>
          ((await inner.end()) as Array<{ row: Record<string, unknown> }>).map(
            (change) => ({
              ...change,
              row: Object.fromEntries(
                Object.entries(change.row).sort(([left], [right]) =>
                  left < right ? -1 : left > right ? 1 : 0,
                ),
              ),
            }),
          ),
      };
    }

    const rowChanges = (): EffectSource => {
      // Only the terms acceptance is upserted on a filter of several fields.
      const sources = Object.fromEntries(
        STORED.map((name) => {
          const changes = changedRowsIn(() => connection, name);
          return [name, name === TERMS ? withSortedRowKeys(changes) : changes];
        }),
      ) as Record<string, EffectSource>;
      return {
        async begin() {
          for (const source of Object.values(sources)) await source.begin();
        },
        async end() {
          const out: Record<string, unknown> = {};
          for (const [name, source] of Object.entries(sources)) {
            out[name] = await source.end();
          }
          return out;
        },
      };
    };

    function redact(value: unknown): unknown {
      if (typeof value === 'string')
        return value.split(database).join('<database>');
      if (Array.isArray(value)) return value.map(redact);
      if (value instanceof Date) return value;
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (
          Object.keys(record).length === 1 &&
          typeof record.$oid === 'string'
        ) {
          return { $oid: labelOid(record.$oid) };
        }
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) return value;
        const out: Record<string, unknown> = {};
        for (const [key, inner] of Object.entries(record)) {
          out[key] = redact(inner);
        }
        return out;
      }
      return value;
    }

    function redacted(source: EffectSource): EffectSource {
      return {
        begin: () => source.begin(),
        end: async () => redact(await source.end()),
      };
    }

    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/quest-registration-p4`,
      {
        effects: {
          warnings: redacted(warnings()),
          commands: redacted(commandLog()),
          rows: redacted(rowChanges()),
          hooks: {
            begin() {
              hooks.notify.length = 0;
              hooks.analytics.length = 0;
              hooks.fence.length = 0;
            },
            end() {
              return {
                notify: hooks.notify.splice(0),
                analytics: hooks.analytics.splice(0),
                fence: hooks.fence.splice(0),
              };
            },
          },
        },
      },
    );

    function failingModel<T>(
      name: string,
      schema: mongoose.Schema,
      view: string,
    ): Model<T> {
      const cloned = schema.clone();
      cloned.set('collection', view);
      return connection.model(name, cloned, view) as unknown as Model<T>;
    }

    async function seedDecoy(): Promise<void> {
      // `_id`, `user_id` and `merged_into_user_id` are ObjectIds on the schema.
      // `id_firebase`, `referral_code`, `version` and `content_sha256` are strings.
      await connection.collection(USERS).insertMany([
        {
          _id: IDS.decoy,
          id_firebase: 'decoy-firebase',
          email: 'decoy@example.com',
          mobile: '+66800000000',
          country: 'TH',
          market: 'TH',
          referral_code: 'OTHER1',
        },
        {
          _id: IDS.stranger,
          id_firebase: 'stranger-firebase',
          email: 'stranger@example.com',
          mobile: '+66800000002',
          country: 'TH',
          market: 'TH',
        },
      ]);
      // One terms row per predicate of `{ user_id, version, content_sha256 }`.
      // Each differs from the registration key (member, 2.2, SHA) in that
      // field alone, so dropping one predicate matches exactly one row.
      // `source` is not in the unique key, so a same-key other source cannot
      // sit beside the registration row. That case is its own step.
      const accepted = {
        accepted_at: ACCEPTED,
        source: 'registration' as const,
      };
      await connection.collection(TERMS).insertMany([
        {
          user_id: IDS.stranger,
          version: '2.2',
          content_sha256: SHA,
          ...accepted,
        },
        {
          user_id: IDS.member,
          version: '9.9',
          content_sha256: SHA,
          ...accepted,
        },
        {
          user_id: IDS.member,
          version: '2.2',
          content_sha256: SHA_OTHER,
          ...accepted,
        },
        {
          user_id: IDS.decoy,
          version: '1.0',
          content_sha256: SHA_OTHER,
          ...accepted,
        },
      ]);
      await connection.collection(DECISIONS).insertMany([
        {
          user_id: IDS.stranger,
          version: '2.2',
          content_sha256: SHA,
          decision: 'accepted',
          decided_at: ACCEPTED,
          source: 'registration',
        },
        {
          user_id: IDS.member,
          version: '9.9',
          content_sha256: SHA,
          decision: 'accepted',
          decided_at: ACCEPTED,
          source: 'registration',
        },
        {
          user_id: IDS.decoy,
          version: '1.0',
          content_sha256: SHA_OTHER,
          decision: 'accepted',
          decided_at: ACCEPTED,
          source: 'registration',
        },
      ]);
    }

    async function empty(): Promise<void> {
      for (const name of STORED) {
        await connection.collection(name).deleteMany({});
      }
    }

    function userDocument(
      id: Types.ObjectId,
      firebase: string,
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: id,
        id_firebase: firebase,
        country: 'TH',
        market: 'TH',
        terms_version_accepted: '2.2',
        terms_content_sha256_accepted: SHA,
        terms_accepted_at: ACCEPTED,
        ...extra,
      };
    }

    function input(
      over: {
        source?: string;
        referral_id?: string;
        occurred_at?: Date;
        user?: Record<string, unknown>;
      } = {},
    ): VerifiedRegistrationInput {
      const { user, ...rest } = over;
      return {
        source: 'firebase:google.com',
        occurred_at: OCCURRED,
        user: {
          _id: IDS.member,
          id_firebase: 'firebase-new',
          email: 'new@example.com',
          mobile: '+66812345678',
          provider: 'google.com',
          country: 'TH',
          market: 'TH',
          terms_version_accepted: '2.2',
          terms_content_sha256_accepted: SHA,
          terms_accepted_at: ACCEPTED,
          ...(user ?? {}),
        },
        ...rest,
      };
    }

    function build(
      options: {
        journal?: boolean;
        /** The read that says whether the journal is required fails. */
        journalFails?: Error;
        /** The fence fails, after it is logged. */
        fenceFails?: Error;
        ready?: Error;
        availability?: Error;
        launched?: readonly string[];
        /** `answers` is what the provider returns, whatever its type. */
        bonus?:
          boolean | Error | 'absent' | 'not-an-error' | { answers: unknown };
        window?: number | Error | 'absent' | { answers: unknown };
        notify?: boolean;
        /** With `notify`: the hook that fails, after it is logged. */
        hookFails?: 'analytics' | 'notify';
        connection?: Connection;
        userModel?: Model<User>;
        termsModel?: Model<TermsAcceptance>;
        decisionModel?: Model<TermsDecision>;
        transitionModel?: Model<QuestAccountTransition>;
        outboxModel?: Model<QuestOutbox>;
      } = {},
    ): AccountRegistrationService {
      const journal = options.journal === true;
      const topology = {
        durableJournalRequired: options.journalFails
          ? jest.fn().mockRejectedValue(options.journalFails)
          : jest.fn().mockResolvedValue(journal),
        assertReady: options.ready
          ? jest.fn().mockRejectedValue(options.ready)
          : jest
              .fn()
              .mockResolvedValue({ supported: true, topology: 'replica-set' }),
      };
      const revisionFence = {
        freezeMatchingInSession: jest.fn(
          async (at: Date, session?: { inTransaction?: () => boolean }) => {
            // The fence belongs to the registration's own transaction. A
            // call made without that open session says so in the log.
            hooks.fence.push(
              session?.inTransaction?.() === true
                ? at.toISOString()
                : `${at.toISOString()} outside the transaction`,
            );
            if (options.fenceFails) throw options.fenceFails;
            return 0;
          },
        ),
      };
      const launched = options.launched ?? ['TH'];
      const marketAvailability = {
        getAvailability: options.availability
          ? jest.fn().mockRejectedValue(options.availability)
          : jest
              .fn()
              .mockResolvedValue(
                resolveMarketAvailability(
                  launched.map((market) => ({ market, launched: true })),
                ),
              ),
      };
      const bonus = options.bonus;
      const bonusProvider =
        bonus === undefined || bonus === 'absent'
          ? undefined
          : jest.fn(async (): Promise<boolean> => {
              if (bonus === 'not-an-error') throw 'bonus down';
              if (bonus instanceof Error) throw bonus;
              // Typed boolean. A step may send what a broken provider
              // could, and the cast is what lets it.
              if (typeof bonus === 'object') return bonus.answers as boolean;
              return bonus;
            });
      const window = options.window;
      const windowProvider =
        window === undefined || window === 'absent'
          ? undefined
          : jest.fn(async (): Promise<number> => {
              if (window instanceof Error) throw window;
              if (typeof window === 'object') return window.answers as number;
              return window;
            });
      const notify = options.notify
        ? jest.fn(async (value: unknown) => {
            hooks.notify.push(value);
            if (options.hookFails === 'notify') throw new Error('mail down');
          })
        : undefined;
      const analytics = options.notify
        ? jest.fn((value: unknown) => {
            hooks.analytics.push(value);
            if (options.hookFails === 'analytics') {
              throw new Error('analytics down');
            }
          })
        : undefined;
      const registration = new MongoAccountRegistrationAdapter(
        (options.userModel ?? users) as never,
        (options.termsModel ?? terms) as never,
        (options.decisionModel ?? decisions) as never,
        (options.transitionModel ?? transitions) as never,
        (options.outboxModel ?? outbox) as never,
      );
      return new AccountRegistrationService(
        (options.connection ?? connection) as never,
        (options.userModel ?? users) as never,
        registration,
        topology as never,
        revisionFence as never,
        marketAvailability as never,
        notify,
        analytics,
        windowProvider,
        bonusProvider,
      );
    }

    /**
     * Two registrations at once do not agree on the returned user: the loser
     * reads the row inside its transaction, and the winner writes the referral
     * code after the commit. The outcome that stays is who was created.
     */
    function raceOutcome(answers: unknown[]): unknown[] {
      return answers
        .map((row) => {
          const answer = row as Record<string, unknown>;
          if (answer.ok === true) {
            return {
              ok: true,
              created: answer.created ?? null,
              source_event_id: answer.source_event_id ?? null,
            };
          }
          return {
            ok: false,
            name: answer.name ?? null,
            code: answer.code ?? null,
            status: answer.status ?? null,
          };
        })
        .sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right)),
        );
    }

    function thrown(error: unknown): Record<string, unknown> {
      if (error instanceof HttpException) {
        return {
          ok: false,
          name: error.constructor.name,
          status: error.getStatus(),
          response: redact(error.getResponse()),
        };
      }
      const coded = error as {
        name?: string;
        code?: unknown;
        codeName?: unknown;
        message?: string;
        keyPattern?: unknown;
        keyValue?: unknown;
      };
      return {
        ok: false,
        name: coded.name ?? 'Error',
        code: coded.code ?? null,
        codeName: coded.codeName ?? null,
        keyPattern: coded.keyPattern ?? null,
        keyValue: redact(coded.keyValue ?? null),
        message: redact(coded.message ?? ''),
      };
    }

    async function answer(
      service: AccountRegistrationService,
      body: VerifiedRegistrationInput,
    ): Promise<unknown> {
      try {
        const result: VerifiedRegistrationResult =
          await service.registerVerified(body);
        const user = result.user as { toJSON?: () => unknown };
        return {
          ok: true,
          created: result.created,
          source_event_id: result.source_event_id ?? null,
          user: user.toJSON ? user.toJSON() : result.user,
        };
      } catch (error) {
        return thrown(error);
      }
    }

    /** Real reads, and one write method sent to a view the server refuses. */
    function failWrite(method: 'create' | 'findOneAndUpdate'): Model<User> {
      return new Proxy(users, {
        get(target, prop, receiver) {
          if (prop === method) {
            const refused = usersDown[method] as unknown as (
              ...args: unknown[]
            ) => Promise<unknown>;
            return (...args: unknown[]) => refused.apply(usersDown, args);
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as Model<User>;
    }

    /**
     * The real model, except the calls of `method` that `fails` picks. Those
     * go to the same method on `down`, a view the server refuses, so the
     * error is the server's own. `nth` counts this model's calls of `method`
     * from 1, and `args` are the call's arguments.
     */
    function failingCalls<T extends object>(
      real: T,
      down: T,
      method: string,
      fails: (nth: number, args: unknown[]) => boolean = () => true,
    ): T {
      let calls = 0;
      return new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === method) {
            return (...args: unknown[]) => {
              calls += 1;
              const model = (fails(calls, args) ? down : target) as unknown as {
                [name: string]: (...rest: unknown[]) => unknown;
              };
              return model[method](...args);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }

    /** Another account with the same firebase id, stored mid-call. */
    async function insertCompetingAccount(
      stored: Record<string, unknown> = userDocument(
        IDS.other,
        'firebase-new',
        { email: 'stored@example.com' },
      ),
    ): Promise<void> {
      await connection.collection(USERS).insertOne(stored);
    }

    /**
     * The users model `inner`. Just before the call of `method` that `when`
     * picks, `arrive` runs: what another request commits in the middle of
     * this one. `nth` counts this model's calls of `method` from 1. Left out,
     * `when` picks the first call alone, so a callback the driver runs again
     * does not meet a second arrival.
     */
    function arrivingBefore(
      method: 'create' | 'findOneAndUpdate' | 'findById' | 'findOne',
      arrive: () => Promise<void>,
      when: (nth: number, args: unknown[]) => boolean = (nth) => nth === 1,
      inner: Model<User> = users,
    ): Model<User> {
      const model = inner as unknown as {
        [name: string]: (...rest: unknown[]) => unknown;
      };
      let calls = 0;
      return new Proxy(inner, {
        get(target, prop, receiver) {
          if (prop === method) {
            return async (...args: unknown[]) => {
              calls += 1;
              if (when(calls, args)) await arrive();
              return model[method](...args);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as Model<User>;
    }

    /**
     * Real users whose create first lets the other account in. The first read
     * has already missed it. Outside a transaction the real create then meets
     * the server's own duplicate key on `id_firebase`. Inside one, the account
     * landed after the transaction's first read, so the create is a write
     * conflict and the driver runs the callback again.
     */
    function duplicateFirebaseOnCreate(
      stored?: Record<string, unknown>,
    ): Model<User> {
      return arrivingBefore('create', () => insertCompetingAccount(stored));
    }

    async function seedInviter(): Promise<void> {
      await connection.collection(USERS).insertOne(
        userDocument(IDS.kept, 'kept-firebase', {
          email: 'kept@example.com',
        }),
      );
    }

    function unsupportedConnection(
      message?: string,
      tags: { code: number; codeName: string } = {
        code: 20,
        codeName: 'IllegalOperation',
      },
    ): Connection {
      return new Proxy(connection, {
        get(target, prop, receiver) {
          if (prop === 'startSession') {
            return async () => ({
              withTransaction: async () => {
                throw Object.assign(
                  new Error(
                    message ??
                      'Transaction numbers are only allowed on a replica set member or mongos',
                  ),
                  tags,
                );
              },
              endSession: async () => undefined,
            });
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as Connection;
    }

    /**
     * Real sessions whose first commit finds the transaction gone. Just
     * before that commit the server is told to kill the session, which aborts
     * its open transaction. The commit then fails with an error the driver
     * takes for transient (NoSuchTransaction on MongoDB 8.3.7), and the driver
     * runs the whole callback again. Nothing is faked: the abort, the error
     * and the retry are the server's and the driver's own. A recording shows
     * the second run, not the error.
     */
    function firstCommitFails(): Connection {
      return new Proxy(connection, {
        get(target, prop, receiver) {
          if (prop === 'startSession') {
            return async () => {
              const session = await target.startSession();
              const commit = session.commitTransaction.bind(session);
              let commits = 0;
              session.commitTransaction = async (
                ...args: Parameters<typeof commit>
              ): Promise<void> => {
                commits += 1;
                if (commits === 1) {
                  await target
                    .db!.admin()
                    .command({ killSessions: [{ id: session.id!.id }] });
                }
                return commit(...args);
              };
              return session;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as Connection;
    }

    async function play(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      options: { sortCommands?: boolean } = {},
    ): Promise<void> {
      await replay(
        name,
        call,
        async () => redact(await run()),
        async () => {
          // The step's own clock, before any seed, so a step does not depend
          // on which steps ran before it. The prefix is the minute offset.
          const minutes = Number.parseInt(name, 10);
          jest.setSystemTime(
            new Date(
              FROZEN.getTime() +
                (Number.isFinite(minutes) ? minutes : 0) * 60_000,
            ),
          );
          pinObjectIds();
          sortCommands = options.sortCommands === true;
          labelPinnedIds = sortCommands;
          await seedDecoy();
          if (prepare) await prepare();
        },
      );
    }

    /** One step, one test, so `jest -t <name>` runs that step alone. */
    function step(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      options: { sortCommands?: boolean } = {},
    ): void {
      it(name, async () => {
        await play(name, call, run, prepare, options);
      });
    }

    /**
     * Puts the environment back key by key, in place. Assigning a copy to
     * `process.env` would swap jest's string-coercing object for a plain one
     * for the rest of the file.
     */
    function restoreEnv(snapshot: Record<string, string | undefined>): void {
      for (const key of Object.keys(process.env)) {
        if (snapshot[key] === undefined) delete process.env[key];
      }
      for (const [key, value] of Object.entries(snapshot)) {
        if (value !== undefined && process.env[key] !== value) {
          process.env[key] = value;
        }
      }
    }

    async function withEnv(
      vars: Record<string, string | undefined>,
      run: () => Promise<unknown>,
    ): Promise<unknown> {
      const before = { ...process.env };
      for (const [key, value] of Object.entries(vars)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        return await run();
      } finally {
        restoreEnv(before);
      }
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: FROZEN,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      database = `recorded_quest_registration_p4_${process.pid}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema, USERS);
      points = connection.model(Point.name, PointSchema, POINTS);
      transitions = connection.model(
        QuestAccountTransition.name,
        QuestAccountTransitionSchema,
        TRANSITIONS,
      );
      outbox = connection.model(QuestOutbox.name, QuestOutboxSchema, OUTBOX);
      terms = connection.model(
        TermsAcceptance.name,
        TermsAcceptanceSchema,
        TERMS,
      );
      decisions = connection.model(
        TermsDecision.name,
        TermsDecisionSchema,
        DECISIONS,
      );
      for (const model of [
        users,
        points,
        transitions,
        outbox,
        terms,
        decisions,
      ]) {
        await model.createCollection();
        await model.createIndexes();
      }
      await users.collection.createIndex(
        { email: 1 },
        { unique: true, sparse: true, name: 'email_1' },
      );
      await users.collection.createIndex(
        { mobile: 1 },
        { unique: true, sparse: true, name: 'mobile_1' },
      );
      await createFailingView(connection, USERS, 'users_down');
      await createFailingView(connection, TERMS, 'terms_acceptances_down');
      await createFailingView(connection, DECISIONS, 'terms_decisions_down');
      await createFailingView(
        connection,
        TRANSITIONS,
        'quest_account_transitions_down',
      );
      await createFailingView(connection, OUTBOX, 'quest_outbox_down');
      usersDown = failingModel('UserDown', UserSchema, 'users_down');
      termsDown = failingModel(
        'TermsDown',
        TermsAcceptanceSchema,
        'terms_acceptances_down',
      );
      decisionsDown = failingModel(
        'DecisionsDown',
        TermsDecisionSchema,
        'terms_decisions_down',
      );
      transitionsDown = failingModel(
        'TransitionsDown',
        QuestAccountTransitionSchema,
        'quest_account_transitions_down',
      );
      outboxDown = failingModel(
        'OutboxDown',
        QuestOutboxSchema,
        'quest_outbox_down',
      );
    });

    const originalEnv = { ...process.env };

    beforeEach(async () => {
      restoreEnv(originalEnv);
      jest.setSystemTime(FROZEN);
      pinObjectIds();
      await empty();
    });

    afterAll(async () => {
      restoreEnv(originalEnv);
      jest.useRealTimers();
      await connection?.close();
    });

    const termsCases: Array<[string, Record<string, unknown>]> = [
      ['01-invalid-terms-version', { terms_version_accepted: 'v2' }],
      ['02-invalid-terms-sha', { terms_content_sha256_accepted: 'zz' }],
      ['03-invalid-terms-date', { terms_accepted_at: '2026-08-02' }],
      [
        '04-missing-terms',
        {
          terms_version_accepted: undefined,
          terms_content_sha256_accepted: undefined,
          terms_accepted_at: undefined,
        },
      ],
    ];
    for (const [name, user] of termsCases) {
      step(name, { case: name }, () =>
        answer(build(), input({ user: { ...input().user, ...user } })),
      );
    }

    const sourceCases: Array<[string, VerifiedRegistrationInput]> = [
      [
        '05-missing-firebase-id',
        input({ user: { id_firebase: undefined as never } }),
      ],
      ['06-blank-firebase-id', input({ user: { id_firebase: '   ' } })],
      ['07-source-disabled-email-otp', input({ source: 'email_otp' })],
      ['08-source-disabled-crossmint', input({ source: 'crossmint' })],
      ['09-source-disabled-direct', input({ source: 'direct_user_create' })],
      [
        '10-source-disabled-firebase-unknown',
        input({ source: 'firebase:unknown' }),
      ],
      ['11-source-disabled-unlisted', input({ source: 'not-a-source' })],
      ['12-source-alias-email-link', input({ source: 'firebase:emaillink' })],
      [
        '13-source-alias-microsoft-oidc',
        input({ source: 'firebase:oidc.microsoft' }),
      ],
    ];
    for (const [name, body] of sourceCases) {
      const journal = name.startsWith('12') || name.startsWith('13');
      step(name, { source: body.source, firebase: body.user.id_firebase }, () =>
        answer(build({ journal }), body),
      );
    }

    step('14-availability-read-fails', { case: 'availability' }, () =>
      answer(build({ availability: new Error('availability down') }), input()),
    );
    step('15-v2-assert-ready-fails', { case: 'ready' }, () =>
      answer(
        build({ journal: true, ready: new Error('readiness down') }),
        input(),
      ),
    );

    step('20-legacy-creates-new-user', { path: 'legacy' }, () =>
      answer(build(), input()),
    );
    step(
      '21-legacy-existing-user',
      { path: 'legacy', found: true },
      () => answer(build(), input()),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.other, 'firebase-new', {
            email: 'stored@example.com',
            mobile: '+66899999999',
          }),
        );
      },
    );
    step(
      '22-legacy-existing-user-without-terms',
      { path: 'legacy', found: 'no-terms' },
      () => answer(build(), input()),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: IDS.other,
          id_firebase: 'firebase-new',
        });
      },
    );
    step(
      '23-legacy-second-acceptance-same-key',
      { path: 'legacy', upsert: 'terms' },
      () => answer(build(), input()),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.other, 'firebase-new', {
            email: 'stored@example.com',
          }),
        );
        await connection.collection(TERMS).insertOne({
          user_id: IDS.other,
          version: '2.2',
          content_sha256: SHA,
          accepted_at: new Date('2026-01-01T00:00:00.000Z'),
          source: 'registration',
        });
      },
    );
    step(
      '24-legacy-blank-email-and-mobile',
      { path: 'legacy', blank: true },
      () =>
        answer(
          build(),
          input({
            user: { email: '  ', mobile: '', country: '' },
          }),
        ),
    );
    step('25-legacy-market-from-phone', { path: 'legacy', market: 'VN' }, () =>
      answer(
        build({ launched: ['TH', 'VN'] }),
        input({
          user: {
            country: 'Vietnam',
            mobile: '+84900000000',
            market: 'TH',
          },
        }),
      ),
    );
    step(
      '26-legacy-market-from-browse-without-phone',
      { path: 'legacy', market: 'browse' },
      () =>
        answer(
          build({ launched: ['TH', 'VN'] }),
          input({
            user: { mobile: '  ', country: 'TH', market: 'VN' },
          }),
        ),
    );
    step(
      '27-legacy-unlaunched-market-lands-on-th',
      { path: 'legacy', market: 'unlaunched' },
      () =>
        answer(
          build({ launched: ['TH'] }),
          input({
            user: { mobile: undefined, country: undefined, market: 'VN' },
          }),
        ),
    );

    step(
      '28-legacy-inviter-by-id',
      { path: 'legacy', referral: 'id' },
      () =>
        answer(
          build({ notify: true, bonus: true, window: 30 }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
          }),
        );
      },
    );
    step('29-legacy-self-inviter', { path: 'legacy', referral: 'self' }, () =>
      answer(
        build({ notify: true }),
        input({ referral_id: IDS.member.toHexString() }),
      ),
    );
    step(
      '30-legacy-missing-referrer',
      { path: 'legacy', referral: 'missing' },
      () =>
        answer(
          build({ notify: true }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
    );
    step('31-legacy-junk-inviter', { path: 'legacy', referral: 'junk' }, () =>
      answer(build(), input({ referral_id: 'undefined' })),
    );
    step(
      '32-legacy-invite-code',
      { path: 'legacy', referral: 'code' },
      () => answer(build({ notify: true }), input({ referral_id: 'k7m2qx' })),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
            referral_code: 'K7M2QX',
          }),
        );
      },
    );
    step(
      '33-legacy-unknown-invite-code',
      { path: 'legacy', referral: 'unknown-code' },
      () => answer(build(), input({ referral_id: 'ZZZZZZ' })),
    );
    step(
      '34-legacy-merged-referrer',
      { path: 'legacy', referral: 'merged' },
      () =>
        answer(
          build({ notify: true }),
          input({ referral_id: IDS.closed.toHexString() }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
          }),
        );
        await connection.collection(USERS).insertOne({
          _id: IDS.closed,
          id_firebase: 'closed-firebase',
          email: 'closed@example.com',
          merged_into_user_id: IDS.kept,
        });
      },
    );
    step(
      '35-legacy-malformed-merge-pointer',
      { path: 'legacy', referral: 'malformed' },
      () => answer(build(), input({ referral_id: IDS.closed.toHexString() })),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: IDS.closed,
          id_firebase: 'closed-firebase',
          email: 'closed@example.com',
          merged_into_user_id: 'not-an-id',
        });
      },
    );

    const bonusCases: Array<[string, Parameters<typeof build>[0]]> = [
      ['36-legacy-bonus-true', { bonus: true }],
      ['37-legacy-bonus-false', { bonus: false }],
      ['38-legacy-bonus-read-fails', { bonus: new Error('bonus down') }],
      ['39-legacy-bonus-absent', { bonus: 'absent' }],
      ['40-legacy-window-days', { bonus: true, window: 45 }],
      ['41-legacy-window-invalid', { window: 0 }],
      ['42-legacy-window-read-fails', { window: new Error('window down') }],
    ];
    for (const [name, options] of bonusCases) {
      step(
        name,
        { case: name },
        () =>
          answer(
            build(options),
            input({
              referral_id:
                name.startsWith('40') ||
                name.startsWith('41') ||
                name.startsWith('42')
                  ? IDS.kept.toHexString()
                  : undefined,
            }),
          ),
        name.startsWith('40') || name.startsWith('41') || name.startsWith('42')
          ? async () => {
              await connection.collection(USERS).insertOne(
                userDocument(IDS.kept, 'kept-firebase', {
                  email: 'kept@example.com',
                }),
              );
            }
          : undefined,
      );
    }

    step(
      '43-legacy-duplicate-email',
      { path: 'legacy', unique: 'email' },
      () => answer(build(), input()),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: IDS.emailOwner,
          id_firebase: 'email-owner',
          email: 'new@example.com',
        });
      },
    );
    step(
      '44-legacy-duplicate-mobile',
      { path: 'legacy', unique: 'mobile' },
      () => answer(build(), input({ user: { email: 'other@example.com' } })),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: IDS.mobileOwner,
          id_firebase: 'mobile-owner',
          mobile: '+66812345678',
        });
      },
    );
    step(
      '45-legacy-second-user-invite-code-collides',
      { path: 'legacy', unique: 'referral_code' },
      async () => {
        const service = build();
        const first = await answer(service, input());
        const second = await answer(
          service,
          input({
            user: {
              _id: IDS.second,
              id_firebase: 'firebase-second',
              email: 'second@example.com',
              mobile: '+66822222222',
            },
          }),
        );
        return [first, second];
      },
    );

    step('46-legacy-user-read-fails', { path: 'legacy', fail: 'read' }, () =>
      answer(build({ userModel: usersDown }), input()),
    );
    step(
      '47-legacy-user-upsert-fails',
      { path: 'legacy', fail: 'upsert' },
      () =>
        answer(build({ userModel: failWrite('findOneAndUpdate') }), input()),
    );
    step(
      '48-legacy-terms-upsert-fails',
      { path: 'legacy', fail: 'terms' },
      () => answer(build({ termsModel: termsDown }), input()),
    );
    step(
      '49-legacy-decision-write-fails',
      { path: 'legacy', fail: 'decision' },
      () => answer(build({ decisionModel: decisionsDown }), input()),
    );
    step(
      '50-legacy-upsert-returns-no-account',
      { path: 'legacy', fail: 'empty-upsert' },
      () => {
        const real = users;
        const wrapped = new Proxy(real, {
          get(target, prop, receiver) {
            if (prop === 'findOneAndUpdate') {
              return async (...args: unknown[]) => {
                await target.findOneAndUpdate(...(args as never[]));
                return null;
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return answer(build({ userModel: wrapped as never }), input());
      },
    );
    step(
      '51-compensating-creates-user',
      { path: 'compensating', created: true },
      () => answer(build({ connection: unsupportedConnection() }), input()),
    );
    step(
      '52-compensating-existing-user',
      { path: 'compensating', found: true },
      () => answer(build({ connection: unsupportedConnection() }), input()),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.other, 'firebase-new', {
            email: 'stored@example.com',
          }),
        );
      },
    );
    step(
      '53-compensating-refused-in-production',
      { path: 'compensating', production: true },
      () =>
        withEnv({ NODE_ENV: 'production' }, () =>
          answer(build({ connection: unsupportedConnection() }), input()),
        ),
    );
    step(
      '54-compensating-duplicate-email-rethrows',
      { path: 'compensating', unique: 'email' },
      () => answer(build({ connection: unsupportedConnection() }), input()),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: IDS.emailOwner,
          id_firebase: 'email-owner',
          email: 'new@example.com',
        });
      },
    );
    step(
      '55-compensating-create-refused-deletes-acceptance',
      { path: 'compensating', fail: 'create' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            userModel: failWrite('create'),
          }),
          input(),
        ),
    );
    step(
      '56-compensating-create-committed-then-errors',
      { path: 'compensating', fail: 'acknowledged' },
      () => {
        const wrapped = new Proxy(users, {
          get(target, prop, receiver) {
            if (prop === 'create') {
              return async (...args: unknown[]) => {
                await target.create(...(args as never[]));
                throw Object.assign(new Error('E11000 duplicate key'), {
                  code: 11000,
                  codeName: 'DuplicateKey',
                });
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return answer(
          build({
            connection: unsupportedConnection(),
            userModel: wrapped as never,
          }),
          input(),
        );
      },
    );
    step(
      '57-compensating-create-returns-no-account',
      { path: 'compensating', fail: 'empty-create' },
      () => {
        const wrapped = new Proxy(users, {
          get(target, prop, receiver) {
            if (prop === 'create') return async () => [];
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return answer(
          build({
            connection: unsupportedConnection(),
            userModel: wrapped as never,
          }),
          input(),
        );
      },
    );
    step(
      '58-legacy-row-without-version',
      { path: 'legacy', legacy: 'no __v' },
      () => answer(build(), input()),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: IDS.other,
          id_firebase: 'firebase-new',
          email: 'stored@example.com',
          terms_version_accepted: '2.2',
          terms_content_sha256_accepted: SHA,
          terms_accepted_at: ACCEPTED,
        });
      },
    );

    step(
      '59-legacy-two-at-once',
      { path: 'legacy', race: true },
      async () => {
        const service = build();
        const body = input({ user: { email: undefined, mobile: undefined } });
        const answers = await Promise.all([
          answer(service, body),
          answer(service, {
            ...body,
            user: { ...body.user },
          }),
        ]);
        return raceOutcome(answers);
      },
      undefined,
      { sortCommands: true },
    );

    const enabled = [
      'firebase:phone',
      'firebase:password',
      'firebase:google.com',
      'firebase:facebook.com',
      'firebase:apple.com',
      'firebase:twitter.com',
      'firebase:microsoft.com',
      'line',
      'telegram',
      'telegram_bot',
      'minipay_siwe',
    ];
    for (const source of enabled) {
      const slug = source.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
      step(`60-v2-source-${slug}`, { path: 'v2', source }, () =>
        answer(
          build({ journal: true, notify: true }),
          input({
            source,
            user: {
              id_firebase: `firebase-${slug}`,
              email: `${slug}@example.com`,
              mobile: undefined,
            },
          }),
        ),
      );
    }
    step(
      '61-v2-existing-user',
      { path: 'v2', found: true },
      () => answer(build({ journal: true }), input()),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.other, 'firebase-new', {
            email: 'stored@example.com',
          }),
        );
      },
    );
    step(
      '62-v2-with-inviter',
      { path: 'v2', referral: true },
      () =>
        answer(
          build({ journal: true, notify: true, bonus: true, window: 30 }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
          }),
        );
      },
    );
    step(
      '63-v2-occurred-at-defaults-to-now',
      { path: 'v2', occurred_at: 'default' },
      () => {
        const body = input();
        delete (body as { occurred_at?: Date }).occurred_at;
        return answer(build({ journal: true }), body);
      },
    );

    const rollbackCases: Array<[string, () => Parameters<typeof build>[0]]> = [
      ['64-v2-user-read-fails', () => ({ userModel: usersDown })],
      ['65-v2-user-create-fails', () => ({ userModel: failWrite('create') })],
      ['66-v2-terms-fails', () => ({ termsModel: termsDown })],
      ['67-v2-decision-fails', () => ({ decisionModel: decisionsDown })],
      ['68-v2-transition-fails', () => ({ transitionModel: transitionsDown })],
      ['69-v2-outbox-fails', () => ({ outboxModel: outboxDown })],
    ];
    for (const [name, models] of rollbackCases) {
      step(name, { path: 'v2', fail: name }, () =>
        answer(build({ journal: true, ...models() }), input()),
      );
    }
    step(
      '70-v2-duplicate-transition',
      { path: 'v2', unique: 'transition' },
      () => answer(build({ journal: true }), input()),
      async () => {
        await connection.collection(TRANSITIONS).insertOne({
          transition_id: `account:${IDS.member.toHexString()}:created:v1`,
          user_id: IDS.member,
          version: 1,
          registration_source: 'firebase_google',
          occurred_at: OCCURRED,
          payload_hash: 'already',
        });
      },
    );
    step(
      '71-v2-duplicate-outbox',
      { path: 'v2', unique: 'outbox' },
      () => answer(build({ journal: true }), input()),
      async () => {
        await connection.collection(OUTBOX).insertOne({
          source_type: 'account_registration',
          source_event_id: `account:${IDS.member.toHexString()}:created:v1`,
          aggregate_id: IDS.member.toHexString(),
          event_type: 'account_created',
          transition_version: 1,
          occurred_at: OCCURRED,
          payload: { user_id: IDS.member.toHexString() },
          status: 'pending',
          attempts: 0,
        });
      },
    );

    step(
      '72-v2-two-at-once',
      { path: 'v2', race: true },
      async () => {
        const service = build({ journal: true });
        const body = input({ user: { email: undefined, mobile: undefined } });
        const answers = await Promise.all([
          answer(service, body),
          answer(service, { ...body, user: { ...body.user } }),
        ]);
        return raceOutcome(answers);
      },
      undefined,
      { sortCommands: true },
    );

    const minted = (): VerifiedRegistrationInput => {
      const body = input();
      delete body.user._id;
      return body;
    };
    step('73-v2-mints-the-account-id', { path: 'v2', id: 'minted' }, () =>
      answer(build({ journal: true, notify: true }), minted()),
    );
    step(
      '74-legacy-mints-the-account-id',
      { path: 'legacy', id: 'minted' },
      () => answer(build(), minted()),
    );
    step(
      '75-compensating-duplicate-firebase-keeps-the-winner',
      { path: 'compensating', unique: 'id_firebase' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            // Seeded before the call, the other account is found by the first
            // read and the step is 52 again. It has to land after that read.
            userModel: duplicateFirebaseOnCreate(),
          }),
          input(),
        ),
    );
    step(
      '76-v2-inviter-without-a-notify-hook',
      { path: 'v2', referral: 'kept', notify: false },
      () =>
        answer(
          build({ journal: true, bonus: true, window: 30 }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
          }),
        );
      },
    );
    step(
      '77-v2-bonus-read-throws-a-non-error',
      { path: 'v2', bonus: 'not-an-error' },
      () =>
        answer(
          build({
            journal: true,
            bonus: 'not-an-error',
            notify: true,
          }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
          }),
        );
      },
    );

    step(
      '78-compensating-mints-the-account-id',
      { path: 'compensating', id: 'minted' },
      () => answer(build({ connection: unsupportedConnection() }), minted()),
    );
    step(
      '79-v2-inviter-bonus-absent',
      { path: 'v2', referral: 'kept', bonus: 'absent' },
      () =>
        answer(
          build({ journal: true, bonus: 'absent', notify: true, window: 30 }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
          }),
        );
      },
    );
    step(
      '80-compensating-transactions-unsupported',
      { path: 'compensating', gate: 'transactions unsupported' },
      () =>
        answer(
          build({
            connection: unsupportedConnection('Transactions unsupported'),
          }),
          input(),
        ),
    );
    step(
      '81-illegal-operation-another-message-is-not-compensated',
      { path: 'transaction', gate: 'other message' },
      () =>
        answer(
          build({
            connection: unsupportedConnection('not a transaction problem'),
          }),
          input(),
        ),
    );
    step(
      '82-compensating-other-source-is-not-deleted',
      { path: 'compensating', terms: 'other-source' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            userModel: failWrite('create'),
          }),
          input(),
        ),
      async () => {
        // Same user, version and sha as the registration write. The unique
        // key has no source, so this row is the one the upsert matches.
        // The delete that follows filters on source 'registration'.
        await connection.collection(TERMS).insertOne({
          user_id: IDS.member,
          version: '2.2',
          content_sha256: SHA,
          accepted_at: ACCEPTED,
          source: 'reauthenticated_acceptance',
        });
      },
    );
    step(
      '83-illegal-operation-without-a-message-is-not-compensated',
      { path: 'transaction', gate: 'blank message' },
      () => {
        const blank = new Proxy(connection, {
          get(target, prop, receiver) {
            if (prop === 'startSession') {
              return async () => ({
                withTransaction: async () => {
                  const error = Object.assign(new Error('placeholder'), {
                    code: 20,
                    codeName: 'IllegalOperation',
                  });
                  Object.defineProperty(error, 'message', { value: undefined });
                  throw error;
                },
                endSession: async () => undefined,
              });
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return answer(build({ connection: blank }), input());
      },
    );
    step(
      '84-compensating-duplicate-firebase-after-the-read',
      { path: 'compensating', unique: 'id_firebase-after-read' },
      () => {
        const wrapped = new Proxy(users, {
          get(target, prop, receiver) {
            if (prop === 'create') {
              return async () => {
                await connection.collection(USERS).insertOne(
                  userDocument(IDS.other, 'firebase-new', {
                    email: 'stored@example.com',
                  }),
                );
                throw Object.assign(new Error('E11000 duplicate key'), {
                  code: 11000,
                  codeName: 'DuplicateKey',
                });
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return answer(
          build({
            connection: unsupportedConnection(),
            userModel: wrapped as never,
          }),
          input(),
        );
      },
    );

    // Steps 85 onward answer the review at c413b75. Each gives a gate, a
    // failure or a transaction that only the command log showed a step whose
    // answer or rows change when that code is wrong.

    // The stamp gates: answers they turn away, the lowest window, and the
    // inviter a window needs.
    const stampCases: Array<[string, Parameters<typeof build>[0], boolean]> = [
      // Not a boolean, so no stamp, whichever way the schema would cast it:
      // 'true' to true, 0 to false.
      [
        '85-legacy-bonus-answer-is-a-string',
        { bonus: { answers: 'true' } },
        false,
      ],
      ['86-legacy-bonus-answer-is-a-number', { bonus: { answers: 0 } }, false],
      // A window is a whole number of days, 1 or more.
      ['87-legacy-window-is-a-fraction', { window: 2.5 }, true],
      ['88-legacy-window-of-one-day', { window: 1 }, true],
      ['89-legacy-window-is-negative', { window: -1 }, true],
      [
        '90-legacy-window-answer-is-a-string',
        { window: { answers: '45' } },
        true,
      ],
      // A valid window and no inviter: the bonus switch is saved and the
      // window is not. Steps 137 and 138 are 28 and 62 without the inviter
      // (the re-check at 015f8a3).
      [
        '137-legacy-window-without-an-inviter',
        { notify: true, bonus: true, window: 30 },
        false,
      ],
      [
        '138-v2-window-without-an-inviter',
        { journal: true, notify: true, bonus: true, window: 30 },
        false,
      ],
    ];
    for (const [name, options, invited] of stampCases) {
      step(
        name,
        { case: name },
        () =>
          answer(
            build(options),
            input({
              referral_id: invited ? IDS.kept.toHexString() : undefined,
            }),
          ),
        invited ? seedInviter : undefined,
      );
    }
    // The path without a transaction stamps the same referral fields.
    step(
      '91-compensating-with-inviter',
      { path: 'compensating', referral: 'id' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            notify: true,
            bonus: true,
            window: 30,
          }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      seedInviter,
    );

    // The fallback needs code 20 and the IllegalOperation name as well as the
    // message. Each step differs from 51 in one of the two alone.
    step(
      '92-unsupported-message-with-another-code-is-not-compensated',
      { path: 'transaction', gate: 'other code' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(undefined, {
              code: 263,
              codeName: 'IllegalOperation',
            }),
          }),
          input(),
        ),
    );
    step(
      '93-unsupported-message-with-another-code-name-is-not-compensated',
      { path: 'transaction', gate: 'other code name' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(undefined, {
              code: 20,
              codeName: 'OperationNotSupportedInTransaction',
            }),
          }),
          input(),
        ),
    );

    // The path without a transaction: each store call fails alone, and the
    // answer and the rows say what stays.
    step(
      '94-compensating-first-read-fails',
      { path: 'compensating', fail: 'first-read' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            userModel: failingCalls(
              users,
              usersDown,
              'findOne',
              (nth) => nth === 1,
            ),
          }),
          input(),
        ),
    );
    step(
      '95-compensating-terms-upsert-fails',
      { path: 'compensating', fail: 'terms' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            termsModel: failingCalls(terms, termsDown, 'updateOne'),
          }),
          input(),
        ),
    );
    step(
      '96-compensating-committed-read-fails-keeps-the-acceptance',
      { path: 'compensating', fail: 'committed-read' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            // The create is refused, and then the read that asks whether the
            // account landed anyway fails too. That read is the one by `_id`.
            userModel: failingCalls(
              failWrite('create'),
              usersDown,
              'findOne',
              (_nth, [filter]) => '_id' in (filter as object),
            ),
          }),
          input(),
        ),
    );
    step(
      '97-compensating-acceptance-delete-fails',
      { path: 'compensating', fail: 'delete' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            termsModel: failingCalls(terms, termsDown, 'deleteOne'),
          }),
          input(),
        ),
      async () => {
        // The e-mail is taken, so the real create fails on a duplicate key
        // and the delete after it is the call that fails here.
        await connection.collection(USERS).insertOne({
          _id: IDS.emailOwner,
          id_firebase: 'email-owner',
          email: 'new@example.com',
        });
      },
    );
    step(
      '98-compensating-winner-read-fails',
      { path: 'compensating', unique: 'id_firebase', fail: 'winner-read' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            // The first read by firebase id is real. The second one, after
            // the duplicate key, is the read for the winner.
            userModel: failingCalls(
              duplicateFirebaseOnCreate(),
              usersDown,
              'findOne',
              (nth, [filter]) => nth > 1 && 'id_firebase' in (filter as object),
            ),
          }),
          input(),
        ),
    );
    step(
      '99-compensating-decision-write-fails',
      { path: 'compensating', fail: 'decision' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            decisionModel: decisionsDown,
          }),
          input(),
        ),
    );
    step(
      '100-compensating-existing-user-terms-upsert-fails',
      { path: 'compensating', found: true, fail: 'terms' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            termsModel: failingCalls(terms, termsDown, 'updateOne'),
          }),
          input(),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.other, 'firebase-new', {
            email: 'stored@example.com',
          }),
        );
      },
    );
    step(
      '101-compensating-winner-terms-upsert-fails',
      { path: 'compensating', unique: 'id_firebase', fail: 'terms' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            userModel: duplicateFirebaseOnCreate(),
            // The first upsert is the new account's own. The second is the
            // winner's.
            termsModel: failingCalls(
              terms,
              termsDown,
              'updateOne',
              (nth) => nth === 2,
            ),
          }),
          input(),
        ),
    );

    // A create that fails for another reason is not a duplicate, even with a
    // same-firebase account in place: the error comes back, and that account
    // is not adopted.
    step(
      '102-compensating-create-fails-otherwise-beside-the-same-firebase',
      { path: 'compensating', fail: 'create', beside: 'id_firebase' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            // The other account lands, then the server refuses the create.
            userModel: arrivingBefore(
              'create',
              () => insertCompetingAccount(),
              (nth) => nth === 1,
              failWrite('create'),
            ),
          }),
          input(),
        ),
    );

    // The outbox insert is the transaction's last write, so no later failure
    // in the callback can show it rolled back. Here the first commit fails
    // and the driver runs the callback again. A write sent outside the
    // session in the first run would still be there, and the second run's
    // insert would meet it as a duplicate key.
    step(
      '103-v2-first-commit-fails-and-the-retry-registers-once',
      { path: 'v2', fail: 'first-commit', referral: 'kept' },
      () =>
        answer(
          build({
            journal: true,
            connection: firstCommitFails(),
            notify: true,
            bonus: true,
            window: 30,
          }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      seedInviter,
    );

    // The hooks run after the commit. One that fails is logged as called and
    // costs nothing: the account is registered and the other hook still runs.
    const hookCases: Array<[string, 'analytics' | 'notify']> = [
      ['104-v2-analytics-hook-throws', 'analytics'],
      ['105-v2-notify-hook-rejects', 'notify'],
    ];
    for (const [name, hookFails] of hookCases) {
      step(
        name,
        { path: 'v2', referral: 'kept', hook: `${hookFails} fails` },
        () =>
          answer(
            build({ journal: true, notify: true, hookFails, bonus: true }),
            input({ referral_id: IDS.kept.toHexString() }),
          ),
        seedInviter,
      );
    }

    // A `referred_by` on the user payload is not an invite. With no inviter
    // resolved, the journal path saves none.
    step(
      '106-v2-payload-referred-by-is-not-saved',
      { path: 'v2', referred_by: 'payload' },
      () =>
        answer(
          build({ journal: true, notify: true }),
          input({ user: { referred_by: IDS.stranger.toHexString() } }),
        ),
    );

    // An account found again is held to the evidence stored on it. Step 22
    // has none of the three fields. Each row here is wrong in one alone.
    const storedEvidence: Array<
      [string, (stored: Record<string, unknown>) => void]
    > = [
      [
        '107-legacy-existing-user-without-a-terms-version',
        (stored) => {
          delete stored.terms_version_accepted;
        },
      ],
      [
        '108-legacy-existing-user-with-a-malformed-terms-sha',
        (stored) => {
          stored.terms_content_sha256_accepted = 'zz';
        },
      ],
      [
        '109-legacy-existing-user-without-a-terms-date',
        (stored) => {
          delete stored.terms_accepted_at;
        },
      ],
    ];
    for (const [name, spoil] of storedEvidence) {
      step(
        name,
        { path: 'legacy', found: name },
        () => answer(build(), input()),
        async () => {
          const stored = userDocument(IDS.other, 'firebase-new', {
            email: 'stored@example.com',
          });
          spoil(stored);
          await connection.collection(USERS).insertOne(stored);
        },
      );
    }

    // The version is two or three runs of digits with dots between, and
    // nothing before or after.
    const versionCases: Array<[string, string]> = [
      ['110-terms-version-with-a-patch-number', '12.10.11'],
      ['111-terms-version-with-a-prefix', 'v2.2'],
      ['112-terms-version-with-a-suffix', '2.2-rc1'],
      ['113-terms-version-with-another-separator', '2-2'],
    ];
    for (const [name, version] of versionCases) {
      step(name, { case: name, version }, () =>
        answer(build(), input({ user: { terms_version_accepted: version } })),
      );
    }

    // Evidence that only reads as valid once it is turned into text is not
    // evidence. A one-item array reads as its item, and a date that is no
    // date is still a Date.
    const shapeCases: Array<[string, Record<string, unknown>]> = [
      ['134-terms-version-in-an-array', { terms_version_accepted: ['2.2'] }],
      ['135-terms-sha-in-an-array', { terms_content_sha256_accepted: [SHA] }],
      [
        '136-terms-date-that-is-no-date',
        { terms_accepted_at: new Date('no date') },
      ],
    ];
    for (const [name, evidence] of shapeCases) {
      step(name, { case: name }, () =>
        answer(build(), input({ user: evidence })),
      );
    }

    // 'undefined' and 'null' are a missing invite that a client turned into
    // text, never a code. Each step stores the owner of the code that the
    // text would fold into, so reading it as a code would find an inviter.
    const literalCases: Array<[string, string, string]> = [
      [
        '114-legacy-inviter-literal-undefined-beside-its-code',
        'undefined',
        'UNDEF1NED',
      ],
      ['115-legacy-inviter-literal-null-beside-its-code', 'null', 'NU11'],
    ];
    for (const [name, literal, code] of literalCases) {
      step(
        name,
        { path: 'legacy', referral: literal, code },
        () => answer(build({ notify: true }), input({ referral_id: literal })),
        async () => {
          await connection.collection(USERS).insertOne(
            userDocument(IDS.kept, 'kept-firebase', {
              email: 'kept@example.com',
              referral_code: code,
            }),
          );
        },
      );
    }

    // The same rule on the other paths: the evidence is the stored account's
    // own, never the caller's. The caller's is valid in all three steps, and
    // the account found has none, as in step 22.
    const bare = (): Record<string, unknown> => ({
      _id: IDS.other,
      id_firebase: 'firebase-new',
    });
    step(
      '116-v2-existing-user-without-terms',
      { path: 'v2', found: 'no-terms' },
      () => answer(build({ journal: true }), input()),
      async () => {
        await connection.collection(USERS).insertOne(bare());
      },
    );
    step(
      '117-compensating-existing-user-without-terms',
      { path: 'compensating', found: 'no-terms' },
      () => answer(build({ connection: unsupportedConnection() }), input()),
      async () => {
        await connection.collection(USERS).insertOne(bare());
      },
    );
    step(
      '118-compensating-winner-without-terms',
      { path: 'compensating', unique: 'id_firebase', winner: 'no-terms' },
      () =>
        answer(
          build({
            connection: unsupportedConnection(),
            userModel: duplicateFirebaseOnCreate(bare()),
          }),
          input(),
        ),
    );

    // A read inside the transaction sees the rows as they stood at the
    // transaction's first read, whatever another request commits afterwards.
    // In each step below that other request lands in the middle of the call,
    // so the same read made outside the session would answer differently.
    step(
      '119-v2-same-firebase-lands-after-the-read',
      { path: 'v2', unique: 'id_firebase-after-read' },
      () =>
        answer(
          build({ journal: true, userModel: duplicateFirebaseOnCreate() }),
          input(),
        ),
    );
    step(
      '120-legacy-same-firebase-lands-after-the-read',
      { path: 'legacy', unique: 'id_firebase-after-read' },
      () =>
        answer(
          build({
            userModel: arrivingBefore('findOneAndUpdate', () =>
              insertCompetingAccount(),
            ),
          }),
          input(),
        ),
    );
    const removeInviter = async (): Promise<void> => {
      await connection.collection(USERS).deleteOne({ _id: IDS.kept });
    };
    step(
      '121-v2-inviter-removed-after-the-read-still-counts',
      { path: 'v2', referral: 'id', inviter: 'removed mid-call' },
      () =>
        answer(
          build({
            journal: true,
            userModel: arrivingBefore('findById', removeInviter),
          }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      seedInviter,
    );
    step(
      '122-legacy-inviter-removed-after-the-read-still-counts',
      { path: 'legacy', referral: 'id', inviter: 'removed mid-call' },
      () =>
        answer(
          build({ userModel: arrivingBefore('findById', removeInviter) }),
          input({ referral_id: IDS.kept.toHexString() }),
        ),
      seedInviter,
    );
    step(
      '123-legacy-code-owner-removed-after-the-read-still-counts',
      { path: 'legacy', referral: 'code', inviter: 'removed mid-call' },
      () =>
        answer(
          build({
            // The read by code, not the registration's own read by firebase id.
            userModel: arrivingBefore(
              'findOne',
              removeInviter,
              (_nth, [filter]) => 'referral_code' in (filter as object),
            ),
          }),
          input({ referral_id: 'k7m2qx' }),
        ),
      async () => {
        await connection.collection(USERS).insertOne(
          userDocument(IDS.kept, 'kept-firebase', {
            email: 'kept@example.com',
            referral_code: 'K7M2QX',
          }),
        );
      },
    );
    step(
      '124-v2-merged-inviter-kept-account-removed-after-the-read',
      { path: 'v2', referral: 'merged', inviter: 'kept removed mid-call' },
      () =>
        answer(
          build({
            journal: true,
            // The first read by id is the closed account. The second follows
            // its merge link to the kept one.
            userModel: arrivingBefore(
              'findById',
              removeInviter,
              (nth) => nth === 2,
            ),
          }),
          input({ referral_id: IDS.closed.toHexString() }),
        ),
      async () => {
        await seedInviter();
        await connection.collection(USERS).insertOne({
          _id: IDS.closed,
          id_firebase: 'closed-firebase',
          email: 'closed@example.com',
          merged_into_user_id: IDS.kept,
        });
      },
    );

    // The acceptance of an account found again is written in the transaction,
    // and nothing follows it there. The first commit fails, the driver runs
    // the callback again, and that run's read fails for good. Written inside
    // the session, the first run's acceptance row is gone.
    const foundAgainCases: Array<[string, boolean]> = [
      ['125-v2-existing-user-commit-fails-then-the-read-fails', true],
      ['126-legacy-existing-user-commit-fails-then-the-read-fails', false],
    ];
    for (const [name, journal] of foundAgainCases) {
      step(
        name,
        {
          path: journal ? 'v2' : 'legacy',
          found: true,
          fail: 'first-commit, then the read',
        },
        () =>
          answer(
            build({
              journal,
              connection: firstCommitFails(),
              userModel: failingCalls(
                users,
                usersDown,
                'findOne',
                (nth) => nth === 2,
              ),
            }),
            input(),
          ),
        async () => {
          await connection.collection(USERS).insertOne(
            userDocument(IDS.other, 'firebase-new', {
              email: 'stored@example.com',
            }),
          );
        },
      );
    }

    // Two refusals at once, and the earlier one answers. The chain is terms
    // evidence, source, availability, firebase id, journal. Each step breaks
    // two neighbours, so a later check moved ahead of an earlier one changes
    // the answer.
    const noFirebaseId = (): VerifiedRegistrationInput =>
      input({ user: { id_firebase: undefined as never } });
    const down = (what: string): Error => new Error(`${what} down`);
    step(
      '127-invalid-terms-and-a-disabled-source',
      { first: 'terms', second: 'source' },
      () =>
        answer(
          build(),
          input({
            source: 'email_otp',
            user: { terms_version_accepted: 'v2' },
          }),
        ),
    );
    step(
      '128-disabled-source-and-availability-down',
      { first: 'source', second: 'availability' },
      () =>
        answer(
          build({ availability: down('availability') }),
          input({ source: 'email_otp' }),
        ),
    );
    step(
      '129-availability-down-and-no-firebase-id',
      { first: 'availability', second: 'firebase id' },
      () =>
        answer(build({ availability: down('availability') }), noFirebaseId()),
    );
    step(
      '130-no-firebase-id-and-journal-read-down',
      { first: 'firebase id', second: 'journal' },
      () => answer(build({ journalFails: down('journal') }), noFirebaseId()),
    );

    // The journal read and the fence fail alone, and readiness is asked only
    // when the journal is required.
    step('131-journal-read-fails', { case: 'journal' }, () =>
      answer(build({ journalFails: down('journal') }), input()),
    );
    step(
      '132-legacy-does-not-ask-for-readiness',
      { path: 'legacy', ready: 'down' },
      () => answer(build({ ready: down('readiness') }), input()),
    );
    step('133-v2-fence-fails', { path: 'v2', fail: 'fence' }, () =>
      answer(build({ journal: true, fenceFails: down('fence') }), input()),
    );

    it('seeds ids in the type the schema declares', async () => {
      await seedDecoy();
      const user = await connection.collection(USERS).findOne({
        _id: IDS.stranger,
      });
      expect(user?._id).toBeInstanceOf(Types.ObjectId);
      expect(typeof user?.id_firebase).toBe('string');
      const terms = await connection
        .collection(TERMS)
        .findOne({ user_id: IDS.member, version: '9.9' });
      expect(terms?.user_id).toBeInstanceOf(Types.ObjectId);
      expect(typeof terms?.content_sha256).toBe('string');
      expect(terms?.source).toBe('registration');
    });

    it('a committed write shows the row it changed', () => {
      const createdAccount = (output: unknown): boolean => {
        if (Array.isArray(output)) return output.some(createdAccount);
        if (output === null || typeof output !== 'object') return false;
        return (output as { created?: unknown }).created === true;
      };
      const dir = `${__dirname}/../test-support/recorded/quest-registration-p4`;
      const files = readdirSync(dir).filter((file) => file.endsWith('.json'));
      expect(files.length).toBeGreaterThan(0);
      const missing: string[] = [];
      for (const file of files) {
        const saved = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
          output: unknown;
          effects: { rows: Record<string, Array<{ op: string }>> };
        };
        if (!createdAccount(saved.output)) continue;
        const inserted = (saved.effects.rows.users ?? []).filter(
          (row) => row.op === 'inserted',
        );
        if (inserted.length === 0) missing.push(file);
      }
      expect(missing).toEqual([]);
    });

    it('replayed every recording', () => {
      // A single `jest -t <step>` replays that step only. The full suite is
      // what has to touch every file. STEP_ALONE is set by that proof run.
      if (process.env.STEP_ALONE === '1') return;
      expect(replay.unreplayed()).toEqual([]);
    });
  },
);
