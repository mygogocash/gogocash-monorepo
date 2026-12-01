import mongoose, { type Connection, type Model } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { PartnerListsModule } from './partner-lists.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6402 Part 29: what `/admin/partner-lists` answers, which rows it changes
 * and which driver commands it sends, recorded on the code BEFORE the folder
 * moves behind the data-access layer (Part 31). The real
 * `PartnerListsModule` on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock, and `AuthAdminGuard`
 * stubbed: the real `RolesGuard` runs, so the role gate is recorded.
 *
 * The baselines are the partners' last good list sizes and their latest
 * refused lists, so each state a status can show is seeded as a whole
 * (`stateOf`), and every step says which. Accept is a transaction: the
 * baseline write and the audit row commit together, which the command log
 * shows by its transaction marks. All rows are synthetic.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/partner-lists';
const BASELINES = 'partner_feed_baselines';
const ACTIVITY = 'admin_activity_events';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

const at = (iso: string) => new Date(iso);
const GOOD_AT = at('2026-11-10T00:00:00.000Z');
const REFUSED_AT = at('2026-11-12T00:00:00.000Z');
const LATER_GOOD_AT = at('2026-11-13T00:00:00.000Z');
const STAMP = at('2026-11-12T00:00:00.000Z');

const row = (id: string, extra: Record<string, unknown>) => ({
  _id: id,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...extra,
});

/** A partner that never had a refused list. */
const clean = (id: string, count: number) =>
  row(id, { last_good_count: count, last_good_at: GOOD_AT });

/** A refused list newer than the last good one. */
const refused = (
  id: string,
  good: number,
  count: number,
  why: 'short_list' | 'feed_incomplete',
) =>
  row(id, {
    last_good_count: good,
    last_good_at: GOOD_AT,
    last_refused_count: count,
    last_refused_at: REFUSED_AT,
    last_refused_why: why,
  });

/**
 * The whole collection for one step. `accesstrade` is never a partner of the
 * guard: its row must never show, never move.
 */
const decoy = refused('accesstrade', 7, 1, 'short_list');
const STATES: Record<string, Array<Record<string, unknown>>> = {
  none: [],
  // involve: a good list and no refusal. optimise: 300 of a good 500 is under
  // the 400 that may hide brands, so the short list waits to be accepted.
  short: [
    clean('involve', 1000),
    refused('optimise', 500, 300, 'short_list'),
    decoy,
  ],
  // involve: a list cut short at the page budget. optimise: an empty list.
  cut: [
    refused('involve', 1000, 700, 'feed_incomplete'),
    refused('optimise', 500, 0, 'short_list'),
    decoy,
  ],
  // involve: 450 of a good 500 is over the 400 minimum, so the current
  // baseline lets it through and nothing waits. optimise: a good run after
  // the refusal.
  settled: [
    refused('involve', 500, 450, 'short_list'),
    row('optimise', {
      last_good_count: 500,
      last_good_at: LATER_GOOD_AT,
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'short_list',
    }),
    decoy,
  ],
  // Stored values the readers must not trust: a zero count, text for a date,
  // a negative refused count, a fractional previous count, an unknown reason.
  odd: [
    row('involve', {
      last_good_count: 0,
      last_good_at: 'not a date',
      last_refused_count: -1,
      last_refused_at: '2026-11-12T00:00:00.000Z',
      last_refused_why: 'short_list',
      accepted_count: 'x',
      accepted_previous_count: 2.5,
      accepted_at: '2026-11-13T00:00:00.000Z',
      accepted_by_label: 42,
    }),
    // A good count with no time, and a refusal reason the guard never writes.
    row('optimise', {
      last_good_count: 500,
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'other',
    }),
  ],
  // A short list and no last good list on record: nothing to compare with.
  first: [
    row('optimise', {
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'short_list',
    }),
    decoy,
  ],
  // A short list whose good run is stored as text: the accept's guarded write
  // finds nothing to match.
  textual: [
    row('optimise', {
      last_good_count: 500,
      last_good_at: 'not a date',
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'short_list',
    }),
    decoy,
  ],
};

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  ...(body === undefined ? {} : { body }),
});
const preview = (source: string) =>
  post(`${ROUTE}/${source}/accept/preview`, {});
const accept = (source: string, over: Record<string, unknown> = {}) =>
  post(`${ROUTE}/${source}/accept`, {
    reason: ' Checked with the partner: the smaller list is real ',
    confirm: true,
    refused_at: REFUSED_AT.toISOString(),
    refused_count: 300,
    ...over,
  });

/** The command as the driver puts it on the wire (BSON round trip). */
function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/** Each command on `collections` with its session, plus every commit or abort. */
function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        for (const entry of summarizeMongoCommand(
          event.commandName,
          onTheWire(event.command),
        )) {
          const collection = (entry as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push({
              ...(entry as Record<string, unknown>),
              session: sessionOf(event.command),
            });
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
      return seen.splice(0);
    },
  };
}

/** A query that rejects when awaited or executed, whatever is chained on it. */
function rejectingQuery(error: Error): unknown {
  const query: Record<string, unknown> = {};
  for (const method of ['lean', 'select', 'sort', 'limit', 'hint']) {
    query[method] = () => query;
  }
  query.exec = () => Promise.reject(error);
  query.then = (
    onFulfilled: (value: unknown) => unknown,
    onRejected: (reason: unknown) => unknown,
  ) => Promise.reject(error).then(onFulfilled, onRejected);
  return query;
}

/**
 * Waits a moment, with a real timer, before the effects after it are read: a
 * read that a failed `Promise.all` left in flight still reaches the driver,
 * and the step's commands must hold it whichever way the race went. It
 * records nothing (an effect that answers `undefined` is left out of the file).
 */
function settled(ms = 60): EffectSource {
  return {
    begin: () => undefined,
    end: () =>
      new Promise<undefined>((resolve) => {
        setTimeout(() => resolve(undefined), ms);
      }),
  };
}

describeLocalMongo(
  'admin partner lists, recorded responses (#6402 Part 29)',
  () => {
    jest.setTimeout(120_000);
    const connRef = (): Connection => connection();
    let side: Connection;
    const sideRef = (): Connection => side;
    const { replay, connection } = useRecordedApp(
      'admin-partner-lists',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, PartnerListsModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: { JWT_ADMIN_SECRET: 'recorded-secret' },
        mongo: { monitorCommands: true, maxPoolSize: 1 },
        newRowsIn: [],
        effects: {
          settle: settled(),
          baselines: changedRowsIn(sideRef, BASELINES),
          activity: changedRowsIn(sideRef, ACTIVITY, { omitInsertedId: true }),
          commands: commandLog(connRef, [BASELINES, ACTIVITY]),
        },
      },
    );

    let clockStep = 0;
    const baselines = () =>
      connection().model(PartnerFeedBaseline.name) as unknown as Model<never>;

    /** Replaces the whole collection, outside the step's own commands. */
    const stateOf = async (name: keyof typeof STATES) => {
      await side.collection(BASELINES).deleteMany({});
      if (STATES[name].length > 0) {
        await side
          .collection(BASELINES)
          .insertMany(STATES[name].map((doc) => ({ ...doc })));
      }
    };

    /** Runs `run` while `baselines[method]` rejects, as a store that went away. */
    const failing = async (
      method: 'find' | 'findOne',
      run: () => Promise<void>,
    ) => {
      const target = baselines() as unknown as Record<
        'find' | 'findOne',
        (...args: unknown[]) => unknown
      >;
      const spy = jest
        .spyOn(target, method)
        .mockImplementation(() => rejectingQuery(new Error('mongo down')));
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
    };

    /** Runs `run` while `collection` refuses the writes the validator names. */
    const refusing = async (
      collection: string,
      validator: Record<string, unknown>,
      run: () => Promise<void>,
    ) => {
      await side.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await side.db!.command({
          collMod: collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    };

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
    });

    afterAll(async () => {
      await side?.close();
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    });

    afterEach(() => {
      resetCaller();
    });

    /** One request against one seeded state. */
    const step = (
      name: string,
      state: keyof typeof STATES | null,
      req: RecordedRequest,
      as: Record<string, unknown> = {},
    ) =>
      it(name, async () => {
        if (state !== null) await stateOf(state);
        Object.assign(caller, as);
        await replay(name, req);
      });

    step('01-status-no-baselines', 'none', get(ROUTE));
    step('02-status-clean-and-short-list', 'short', get(ROUTE));
    step('03-status-cut-and-empty-lists', 'cut', get(ROUTE));
    step('04-status-settled-not-waiting', 'settled', get(ROUTE));
    step('05-status-odd-stored-values', 'odd', get(ROUTE));
    step('06-status-viewer-reads', 'short', get(ROUTE), { role: 'viewer' });

    step('07-preview-clean-partner', 'short', preview('involve'));
    step('08-preview-short-list-waiting', 'short', preview('optimise'));
    step('09-preview-feed-cut-short', 'cut', preview('involve'));
    step('10-preview-empty-list', 'cut', preview('optimise'));
    step('11-preview-settled-not-waiting', 'settled', preview('involve'));
    step('12-preview-unknown-partner', 'short', preview('accesstrade'));
    step('13-preview-country-admin-refused', 'short', preview('optimise'), {
      scope: { kind: 'country', countryCodes: ['TH'] },
    });
    step('14-preview-viewer-refused', 'short', preview('optimise'), {
      role: 'viewer',
    });

    step(
      '15-accept-reason-too-short',
      'short',
      accept('optimise', { reason: '123456789' }),
    );
    step(
      '16-accept-reason-too-long',
      'short',
      accept('optimise', { reason: 'x'.repeat(501) }),
    );
    step(
      '17-accept-confirm-false',
      'short',
      accept('optimise', { confirm: false }),
    );
    step(
      '18-accept-bad-refused-at',
      'short',
      accept('optimise', { refused_at: 'yesterday' }),
    );
    step(
      '19-accept-refused-count-zero',
      'short',
      accept('optimise', { refused_count: 0 }),
    );

    step('20-accept-short-list', 'short', accept('optimise'));
    step('21-accept-same-list-again', null, accept('optimise'));
    it('22-status-after-accept', () =>
      replay('22-status-after-accept', get(ROUTE)));
    step(
      '23-accept-count-changed',
      'short',
      accept('optimise', { refused_count: 299 }),
    );
    step(
      '24-accept-time-changed',
      'short',
      accept('optimise', { refused_at: LATER_GOOD_AT.toISOString() }),
    );
    step('25-accept-nothing-waiting', 'short', accept('involve'));
    step(
      '26-accept-feed-cut-short-blocked',
      'cut',
      accept('involve', { refused_count: 700 }),
    );
    step(
      '27-accept-empty-list-reads-changed',
      'cut',
      accept('optimise', { refused_count: 1 }),
    );
    step('28-accept-guarded-write-misses', 'textual', accept('optimise'));
    step('29-accept-country-admin-refused', 'short', accept('optimise'), {
      scope: { kind: 'country', countryCodes: ['TH'] },
    });
    step('30-accept-region-admin-refused', 'short', accept('optimise'), {
      scope: { kind: 'region', regionIds: ['sea'] },
    });
    step('31-accept-viewer-refused', 'short', accept('optimise'), {
      role: 'viewer',
    });

    it('32-status-read-fails', async () => {
      await stateOf('short');
      await failing('find', () => replay('32-status-read-fails', get(ROUTE)));
    });

    it('33-preview-read-fails', async () => {
      await stateOf('short');
      await failing('findOne', () =>
        replay('33-preview-read-fails', preview('optimise')),
      );
    });

    it('34-accept-read-fails', async () => {
      await stateOf('short');
      await failing('findOne', () =>
        replay('34-accept-read-fails', accept('optimise')),
      );
    });

    it('35-accept-audit-refused-rolls-back', async () => {
      await stateOf('short');
      await refusing(
        ACTIVITY,
        { action: { $ne: 'catalogue.partner_list_accepted' } },
        () => replay('35-accept-audit-refused-rolls-back', accept('optimise')),
      );
    });

    it('36-accept-baseline-write-refused', async () => {
      await stateOf('short');
      await refusing(BASELINES, { accepted_count: { $exists: false } }, () =>
        replay('36-accept-baseline-write-refused', accept('optimise')),
      );
    });

    // The DTO accepts a week date as ISO 8601; the service cannot read it.
    step(
      '37-accept-week-date-refused-at',
      'short',
      accept('optimise', { refused_at: '2026-W46-4' }),
    );

    step('38-accept-list-with-no-previous', 'first', accept('optimise'));
    step(
      '39-accept-reason-not-text',
      'short',
      accept('optimise', { reason: 12345678901 }),
    );

    // The baseline keeps the admin's id cut at 128 characters and the label
    // at 320 (the audit row keeps both whole). A new step goes at the END of
    // the file: the clock is a step's place in it.
    step('40-accept-long-admin-name', 'short', accept('optimise'), {
      sub: 'S'.repeat(200),
      username: 'N'.repeat(400),
    });
  },
);
