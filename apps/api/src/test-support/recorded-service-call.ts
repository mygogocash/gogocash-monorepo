import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import type { EffectSource } from './recorded-response';

/**
 * Recorded service calls for a module with no route (#6396).
 *
 * `recordedResponses` replays HTTP. These modules answer no request, so a
 * `*.recorded.mongo.spec.ts` replays each service call instead and compares
 * the call, the return value and the step's effects (rows, warnings, driver
 * commands) with a file under `src/test-support/recorded/<module>/`.
 * `RECORD_RESPONSES=1` writes a missing file and never overwrites one.
 */

type ReplayOptions = {
  record?: boolean;
  effects?: Record<string, EffectSource>;
};

function encode(value: unknown): unknown {
  if (typeof value === 'undefined') return { $undefined: true };
  return JSON.parse(JSON.stringify(value));
}

type EnvSnapshot = {
  /** The object `process.env` was at the snapshot. A step may replace it. */
  env: NodeJS.ProcessEnv;
  values: Map<string, string>;
};

/**
 * The env object at a step boundary, and every key as a string. A value that
 * is not a string is kept (as its string form) so a later restore does not
 * drop the key. Suites on main replace `process.env`; the object is put back.
 */
function snapshotEnv(): EnvSnapshot {
  const env = process.env;
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) values.set(key, String(value));
  }
  return { env, values };
}

/**
 * Put the snapshotted object back when a step assigned `process.env`, then
 * delete keys the step added and write back keys it changed. Never throws:
 * a suite that already replaced the object must keep running.
 */
function restoreEnv(snapshot: EnvSnapshot): void {
  if (process.env !== snapshot.env) {
    process.env = snapshot.env;
  }
  const env = snapshot.env;
  for (const key of Object.keys(env)) {
    if (!snapshot.values.has(key)) delete env[key];
  }
  for (const [key, value] of snapshot.values) {
    if (env[key] !== value) env[key] = value;
  }
}

type CircusMode = 'skip' | 'only' | 'todo' | undefined;

type CircusNode = {
  type?: string;
  name?: string;
  mode?: CircusMode;
  parent?: CircusNode;
  children?: CircusNode[];
};

type CircusState = {
  rootDescribeBlock?: CircusNode;
  hasFocusedTests?: boolean;
  testNamePattern?: RegExp | null;
};

/**
 * Jest 30 keeps the circus run on `globalThis` under the unexported symbol
 * `JEST_STATE_SYMBOL` (the same slot `jestRunState` reads for `-t`). The
 * fields that decide a test did not run are `test.mode`, the immediate
 * describe's `mode === 'skip'`, `testNamePattern`, and `hasFocusedTests`.
 * Test status is the wrong signal: `unreplayed()` also runs mid-file, before
 * later tests have started. Undefined when the symbol is absent, and the
 * check then stays strict.
 */
function jestCircusState(): CircusState | undefined {
  const symbol = Object.getOwnPropertySymbols(globalThis).find(
    (candidate) => candidate.description === 'JEST_STATE_SYMBOL',
  );
  if (!symbol) return undefined;
  const state = (globalThis as unknown as Record<symbol, unknown>)[symbol];
  if (!state || typeof state !== 'object') return undefined;
  return state as CircusState;
}

function normalizeStepName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Jest's `getTestID`: drop `ROOT_DESCRIBE_BLOCK`, join the rest with a space. */
function circusTestId(test: CircusNode): string {
  const names: string[] = [];
  let current: CircusNode | undefined = test;
  while (current) {
    names.unshift(current.name ?? '');
    current = current.parent;
  }
  names.shift();
  return names.join(' ');
}

function collectCircusTests(node: CircusNode | undefined, out: CircusNode[]) {
  if (!node) return;
  if (node.type === 'test') {
    out.push(node);
    return;
  }
  for (const child of node.children ?? []) collectCircusTests(child, out);
}

/**
 * Jest skips a test when its immediate describe has mode `skip`
 * (`_runTest`'s `parentSkipped`). A nested describe inherits that mode only
 * when it sets none of its own, so a `describe.only` inside a
 * `describe.skip` still runs. Walking every ancestor excuses that test.
 */
function immediateDescribeSkipped(test: CircusNode): boolean {
  return test.parent?.mode === 'skip';
}

/**
 * Jest's skip predicate, plus `todo` (the body never runs). `CI` ignores
 * `.only`, matching `jestRunFilter` (#6785): a focused test on a desk is one
 * test, and in CI it is a commit that must not hide the rest of the file.
 */
function circusTestWouldNotRun(test: CircusNode, state: CircusState): boolean {
  if (immediateDescribeSkipped(test)) return true;
  if (test.mode === 'skip' || test.mode === 'todo') return true;
  if (
    state.hasFocusedTests === true &&
    !process.env.CI &&
    test.mode === undefined
  ) {
    return true;
  }
  const pattern = state.testNamePattern;
  if (pattern instanceof RegExp && !pattern.test(circusTestId(test)))
    return true;
  return false;
}

/**
 * True when this Jest run is narrower than the file: `-t` excludes at least
 * one collected test (an empty tree with a pattern counts), or a focused
 * test is running and `CI` is unset. A pattern that matches every collected
 * test is a full run, so an unowned orphan still fails.
 */
function circusRunIsNarrowed(state: CircusState, tests: CircusNode[]): boolean {
  const pattern = state.testNamePattern;
  const patternNarrows =
    pattern instanceof RegExp &&
    (tests.length === 0 ||
      tests.some((test) => !pattern.test(circusTestId(test))));
  const focusNarrows = state.hasFocusedTests === true && !process.env.CI;
  return patternNarrows || focusNarrows;
}

/**
 * A recording may be missing from this run only with positive evidence its
 * tests did not run. A test owns a file when its title, with spaces, hyphens
 * and case removed, equals the file stem. Every owner must be a test that
 * would not run. A file no test owns is excused only on a narrowed run, so
 * a full run that leaves an orphan still fails.
 */
function recordingNotRun(file: string): boolean {
  const state = jestCircusState();
  if (!state?.rootDescribeBlock) return false;
  const tests: CircusNode[] = [];
  collectCircusTests(state.rootDescribeBlock, tests);
  const stem = normalizeStepName(file.replace(/\.json$/, ''));
  const owners = tests.filter(
    (test) => normalizeStepName(test.name ?? '') === stem,
  );
  if (owners.length > 0) {
    return owners.every((owner) => circusTestWouldNotRun(owner, state));
  }
  return circusRunIsNarrowed(state, tests);
}

export function recordedServiceCalls(dir: string, options: ReplayOptions = {}) {
  const record = options.record ?? process.env.RECORD_RESPONSES === '1';
  const sources = Object.entries(options.effects ?? {});
  const replayed = new Set<string>();

  const replay = async (
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): Promise<void> => {
    replayed.add(`${name}.json`);
    const envBeforeStep = snapshotEnv();
    try {
      if (prepare) await prepare();
      for (const [, source] of sources) await source.begin();
      const output = await run();
      const effects: Record<string, unknown> = {};
      for (const [key, source] of sources) effects[key] = await source.end();
      const live = {
        call: encode(call),
        output: encode(output),
        effects: encode(effects),
      };
      const file = path.join(dir, `${name}.json`);
      if (!existsSync(file)) {
        if (!record) {
          throw new Error(
            `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
          );
        }
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, {
          flag: 'wx',
        });
        return;
      }
      const recorded = JSON.parse(readFileSync(file, 'utf8'));
      expect(live).toStrictEqual(recorded);
    } finally {
      restoreEnv(envBeforeStep);
    }
  };

  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter(
            (file) =>
              file.endsWith('.json') &&
              !replayed.has(file) &&
              !recordingNotRun(file),
          )
          .sort()
      : [];

  return Object.assign(replay, { unreplayed });
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'BSONRegExp' || bson._bsontype === 'RegExp') {
      return { $regex: bson.pattern ?? '', $options: bson.options ?? '' };
    }
    if (bson._bsontype === 'Long' || bson._bsontype === 'Timestamp') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

/**
 * The write or read a service sent, without the driver's session fields.
 * `lsid`, `txnNumber` and `$db` change on every run; the filter, the update
 * and the upsert flag do not. An insert drops the generated `_id`. A find
 * keeps `skip` only when it is not zero, so a find that never skipped stays
 * as the recordings that were made before skip was kept.
 */
export function summarizeMongoCommand(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  if (commandName === 'update' && Array.isArray(command.updates)) {
    return command.updates.map((entry) => {
      const row = entry as {
        q?: unknown;
        u?: unknown;
        upsert?: unknown;
        multi?: unknown;
      };
      return {
        op: 'update',
        collection: command.update,
        filter: plain(row.q),
        update: plain(row.u),
        upsert: row.upsert === true,
        multi: row.multi === true,
      };
    });
  }
  if (commandName === 'find') {
    const row: Record<string, unknown> = {
      op: 'find',
      collection: command.find,
      filter: plain(command.filter),
      limit: command.limit ?? null,
      sort: plain(command.sort ?? null),
      projection: plain(command.projection ?? null),
    };
    // A zero skip is the driver's default. Leaving it out keeps a find that
    // never skipped identical to the recordings made before skip was kept.
    if (typeof command.skip === 'number' && command.skip !== 0) {
      row.skip = command.skip;
    }
    return [row];
  }
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return command.documents.map((entry) => {
      const document = { ...(entry as Record<string, unknown>) };
      // `_id` is generated per call. The fields the service sent stay.
      delete document._id;
      return {
        op: 'insert',
        collection: command.insert,
        document: plain(document),
      };
    });
  }
  if (commandName === 'aggregate') {
    return [
      {
        op: 'aggregate',
        collection: command.aggregate,
        pipeline: plain(command.pipeline),
      },
    ];
  }
  if (commandName === 'count') {
    return [
      {
        op: 'count',
        collection: command.count,
        query: plain(command.query),
      },
    ];
  }
  if (commandName === 'listIndexes') {
    return [{ op: 'listIndexes', collection: command.listIndexes }];
  }
  if (commandName === 'createIndexes') {
    return [
      {
        op: 'createIndexes',
        collection: command.createIndexes,
        indexes: plain(command.indexes),
      },
    ];
  }
  if (commandName === 'findAndModify') {
    return [
      {
        op: 'findAndModify',
        collection: command.findAndModify,
        filter: plain(command.query),
        update: plain(command.update),
        upsert: command.upsert === true,
        new: command.new === true,
      },
    ];
  }
  if (commandName === 'delete' && Array.isArray(command.deletes)) {
    return command.deletes.map((entry) => {
      const row = entry as { q?: unknown; limit?: unknown };
      return {
        op: 'delete',
        collection: command.delete,
        filter: plain(row.q),
        limit: row.limit ?? null,
      };
    });
  }
  return [];
}

/** Nest `Logger.warn` lines during one recorded step, in call order. */
export function loggerWarningLog(): EffectSource {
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
}

/** The rows a command log keeps of one driver command. */
type MongoCommandSummary = (
  commandName: string,
  command: Record<string, unknown>,
) => unknown[];

/** `mongoCommandLog`: the step's effect source, and `concurrently`. */
export type MongoCommandLog = EffectSource & {
  /**
   * Runs `call`, which starts its reads at once (one `Promise.all`), and
   * lists the commands it sends as one entry, `{ concurrent: [...] }`,
   * sorted by JSON text, so a replay compares them as a set. The driver
   * sends such reads in no fixed order: a read that finds no idle
   * connection waits for a new one and is sent when that one has opened.
   * Commands outside the call keep the order the driver started them in,
   * and the call's entry keeps its place among them.
   *
   * The log proves the call started them together. It splits what the call
   * sends into rounds: a new round starts when a read asks the pool for a
   * connection while no read of the call is unanswered (a read whose
   * checkout failed stays open for the driver's retry). In a round, every
   * command (a cursor's getMore or killCursors aside) must belong to a read
   * that asked for its connection before the round's first answer came
   * back. A read that waits for another read's answer asks only after that
   * answer, so it can never pass in that read's round, whatever order the
   * commands reach the wire in. A call that is not one round is refused.
   *
   * `groups` lists the commands of each round for a call that starts its
   * reads in rounds: a `Promise.all`, then, once every read in it has been
   * answered, another. Each round is then its own entry, in order. Do not
   * list groups for a call in which a read waits for only some of the reads
   * before it: its rounds depend on which answer comes back first.
   *
   * The log cannot see a read started after a timer, which is not started
   * together with the reads before it, or a read that fails between its
   * checkout and the wire. Nothing else may use the connection while the
   * call runs.
   */
  concurrently<T>(
    call: () => Promise<T>,
    options?: { groups?: readonly number[] },
  ): Promise<T>;
};

type StartedCommand = {
  commandName: string;
  command: Record<string, unknown>;
  requestId?: number;
};

type MongoClientOf = ReturnType<Connection['getClient']>;

/** Rows in the order of their JSON text: a set listed the same on every run. */
function sortedByText(rows: readonly unknown[]): unknown[] {
  return rows
    .map((row) => ({ row, text: JSON.stringify(row) }))
    .sort((a, b) => {
      if (a.text < b.text) return -1;
      return a.text > b.text ? 1 : 0;
    })
    .map(({ row }) => row);
}

/** What a `concurrently` call saw, in the order it happened. */
type CallEvent =
  | { kind: 'asked' | 'askFailed' | 'answered' }
  | { kind: 'sent'; followUp: boolean; rows: readonly unknown[] };

/**
 * The commands a call sent between two moments with no read unanswered.
 * `asked` counts the reads that asked for a connection before the round's
 * first answer, `sent` its commands other than cursor follow-ups, and
 * `kept` the commands the log keeps.
 */
type Round = {
  asked: number;
  sent: number;
  answered: boolean;
  kept: number;
  rows: unknown[];
};

/** Commands that continue a cursor, so they come after its first answer. */
const CURSOR_FOLLOW_UPS = new Set(['getMore', 'killCursors']);

/**
 * A call's rounds. A read that asks for a connection while no read of the
 * call is unanswered, after the round's first answer, starts a new round.
 * A failed checkout leaves its read open and owes it one more ask (the
 * driver retries a read once), so the next ask is that retry: it neither
 * starts a round nor counts as another read.
 */
function roundsOf(events: readonly CallEvent[]): Round[] {
  const rounds: Round[] = [];
  let unanswered = 0;
  let retriesOwed = 0;
  const round = (starts: boolean): Round => {
    const last = rounds[rounds.length - 1];
    if (last && !starts) return last;
    const next: Round = {
      asked: 0,
      sent: 0,
      answered: false,
      kept: 0,
      rows: [],
    };
    rounds.push(next);
    return next;
  };
  for (const event of events) {
    const last = rounds[rounds.length - 1];
    if (event.kind === 'asked' && retriesOwed > 0) {
      retriesOwed -= 1;
    } else if (event.kind === 'asked') {
      const current = round(unanswered === 0 && last?.answered === true);
      unanswered += 1;
      if (!current.answered) current.asked += 1;
    } else if (event.kind === 'askFailed') {
      retriesOwed += 1;
    } else if (event.kind === 'sent') {
      const current = round(false);
      if (!event.followUp) current.sent += 1;
      if (event.rows.length > 0) {
        current.kept += 1;
        current.rows.push(...event.rows);
      }
    } else {
      unanswered -= 1;
      if (last) last.answered = true;
    }
  }
  return rounds;
}

/** The entries a call adds to the log, and why the log refuses it, if it does. */
function concurrentEntries(
  events: readonly CallEvent[],
  groups: readonly number[] | undefined,
): { entries: Array<{ concurrent: unknown[] }>; refusal?: string } {
  const rounds = roundsOf(events);
  const kept = rounds.filter((round) => round.kept > 0);
  const entries = kept.map((round) => ({
    concurrent: sortedByText(round.rows),
  }));
  if (!groups && entries.length === 0) entries.push({ concurrent: [] });
  const late = rounds.findIndex((round) => round.asked < round.sent);
  if (late >= 0) {
    const { asked, sent } = rounds[late];
    return {
      entries,
      refusal:
        `mongoCommandLog: round ${late + 1} of the call sent ${sent} ` +
        `commands, but only ${asked} asked for a connection before its ` +
        'first answer came back, so they did not start together.',
    };
  }
  const sizes = kept.map((round) => round.kept);
  if (!groups && sizes.length > 1) {
    return {
      entries,
      refusal:
        `mongoCommandLog: the call sent its commands in ${sizes.length} ` +
        `rounds (${sizes.join(', ')}), each after the one before was ` +
        'answered. Wrap only a call that starts its reads at once, or ' +
        'list its rounds in groups.',
    };
  }
  const listed = groups ?? sizes;
  if (
    listed.length !== sizes.length ||
    listed.some((size, index) => size !== sizes[index])
  ) {
    return {
      entries,
      refusal:
        `mongoCommandLog: the call sent its commands in rounds of ` +
        `[${sizes.join(', ')}], but its groups list [${listed.join(', ')}].`,
    };
  }
  return { entries };
}

/**
 * One `concurrently` call: what the driver reports while it runs. A request
 * id names a command in its start event and in its answer, so an answer to
 * a command from before the call is not the call's.
 */
function openConcurrentCall(client: MongoClientOf) {
  const events: CallEvent[] = [];
  const requestIds = new Set<number>();
  const onAsk = () => {
    events.push({ kind: 'asked' });
  };
  const onAskFailed = () => {
    events.push({ kind: 'askFailed' });
  };
  const onAnswer = (event: { requestId?: number }) => {
    if (event.requestId !== undefined && requestIds.has(event.requestId)) {
      events.push({ kind: 'answered' });
    }
  };
  client.on('connectionCheckOutStarted', onAsk);
  client.on('connectionCheckOutFailed', onAskFailed);
  client.on('commandSucceeded', onAnswer);
  client.on('commandFailed', onAnswer);
  return {
    started(event: StartedCommand, kept: readonly unknown[]) {
      if (event.requestId !== undefined) requestIds.add(event.requestId);
      events.push({
        kind: 'sent',
        followUp: CURSOR_FOLLOW_UPS.has(event.commandName),
        rows: kept,
      });
    },
    close(): readonly CallEvent[] {
      client.off('connectionCheckOutStarted', onAsk);
      client.off('connectionCheckOutFailed', onAskFailed);
      client.off('commandSucceeded', onAnswer);
      client.off('commandFailed', onAnswer);
      return events;
    },
  };
}

/**
 * Driver commands against `collections` during one recorded step, in the
 * order the driver started them, except the commands of a `concurrently`
 * call. `summarize` turns a command into the rows the log keeps.
 */
export function mongoCommandLog(
  connection: () => Connection,
  collections: readonly string[],
  summarize: MongoCommandSummary = summarizeMongoCommand,
): MongoCommandLog {
  const seen: unknown[] = [];
  const names = new Set(collections);
  let open: ReturnType<typeof openConcurrentCall> | undefined;
  let listener: ((event: StartedCommand) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      if (open) {
        throw new Error(
          'mongoCommandLog: a concurrently call from the last step is still open.',
        );
      }
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const kept: unknown[] = [];
        for (const row of summarize(event.commandName, event.command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection))
            kept.push(row);
        }
        if (open) open.started(event, kept);
        else seen.push(...kept);
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (open) {
        throw new Error(
          'mongoCommandLog: the step ended with a concurrently call still open. Await it inside the step.',
        );
      }
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
    async concurrently<T>(
      call: () => Promise<T>,
      options: { groups?: readonly number[] } = {},
    ): Promise<T> {
      if (!listener) {
        throw new Error(
          'mongoCommandLog: concurrently runs only inside a recorded step.',
        );
      }
      if (open) {
        throw new Error(
          'mongoCommandLog: a concurrently call may not run inside another.',
        );
      }
      const current = openConcurrentCall(client());
      open = current;
      let outcome: { value: T } | { error: unknown };
      try {
        outcome = { value: await call() };
      } catch (error) {
        outcome = { error };
      }
      open = undefined;
      const { entries, refusal } = concurrentEntries(
        current.close(),
        options.groups,
      );
      seen.push(...entries);
      if (refusal) throw new Error(refusal);
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    },
  };
}
