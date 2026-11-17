import type {
  PosthogPersonDeletionPort,
  PosthogPersonDeletionRearmCounts,
  PosthogPersonDeletionSummary,
} from './posthog-person-deletion.port';
import {
  resolvePostHogApiHost,
  type PosthogDeletionAdvanceOutcome,
  PosthogDeletionAuth,
  PosthogDeletionClaimResult,
  PosthogDeletionErrorClass,
} from './posthog-person-deletion.service';

/**
 * The operator command that runs the PostHog deletion drain by hand (#6645
 * step 4b). The provider's personal API key is never stored on the hosting
 * platform, so in production nothing runs the drain by itself: a person runs
 * this inside the worker's container and pipes the key in for that one run.
 * `scripts/posthog-deletion-drain.ts` is the thin shell (arguments, connection,
 * standard input and output, exit code). Everything it decides is here, with
 * every dependency handed in, so it runs on fakes with no process.
 *
 * Three modes, each a dry run unless `--apply` is given together with
 * `--confirm-target=<hosts>/<database>` matching the target parsed from the
 * connection string: `status` (never writes), `rearm` and `run`.
 *
 * The key: it is read once, from the reader that is handed in (standard input
 * in the script), held in one local variable and passed to `advance`. It is
 * never printed, never put in a message, and a stored one in the environment
 * is a refusal. Output is counts and fixed labels only: no row id, distinct
 * id, hash, UUID or text from the provider or the store.
 *
 * It takes no scheduler lock and reads no cron switch: two drains are safe
 * because every claim is a lease on the row.
 */

export type DrainMode = 'status' | 'rearm' | 'run';

export type DrainOptions = {
  mode: DrainMode;
  apply: boolean;
  /** The `--confirm-target` value as typed. Never printed. */
  confirmTarget?: string;
  /** Claims at most this many times (`run`). */
  max: number;
  /** The project id from `--project`; else `POSTHOG_PROJECT_ID`. */
  project?: string;
};

export type DrainParse =
  | { ok: true; options: DrainOptions }
  | { ok: false; help: boolean; message: string };

/** Hosts and database of the connection string, never its credentials. */
export type DrainTarget = {
  hosts: readonly string[];
  database: string | null;
};

export type DrainWriter = {
  out(line: string): void;
  err(line: string): void;
};

/** The three port methods the command touches, and no other. */
export type DrainPort = Pick<
  PosthogPersonDeletionPort,
  'summarize' | 'countRearmable' | 'rearmUnchecked'
>;

export type DrainDeps = {
  port: DrainPort;
  /** One claim with the key it is given: `service.advanceOne`. */
  advance: (
    now: Date,
    auth: PosthogDeletionAuth,
  ) => Promise<PosthogDeletionClaimResult>;
  now: () => Date;
  target: DrainTarget;
  /**
   * The environment as a plain object. The script hands over `process.env`,
   * the source the service itself reads `POSTHOG_HOST` from.
   */
  env: Readonly<Record<string, string | undefined>>;
  /**
   * Whether the key may be sent to this API host. The script wires the strict
   * `isProviderApiHost`; there is no flag or variable that loosens it.
   */
  checkHost: (host: string) => boolean;
  /** Standard input, as one string. Called only by `run --apply`. */
  readKey: () => Promise<string>;
  write: DrainWriter;
};

export const DRAIN_DEFAULT_MAX = 25;
export const DRAIN_MAX_CLAIMS = 500;
/** 0 everything asked was done; 1 a claim ended as `error` or a call failed; 2 a refusal. */
export const DRAIN_EXIT = { done: 0, failed: 1, refused: 2 } as const;

/** The only API hosts the key is ever sent to. */
const PROVIDER_API_HOSTS: readonly string[] = [
  'https://us.posthog.com',
  'https://eu.posthog.com',
];

/**
 * The strict check the script wires: exactly `https://us.posthog.com` or
 * `https://eu.posthog.com`, no port, path, user info, query or other scheme,
 * compared after parsing with `new URL`, never by substring.
 */
export function isProviderApiHost(host: string): boolean {
  let url: URL;
  try {
    url = new URL(host);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.port === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '' &&
    PROVIDER_API_HOSTS.includes(`https://${url.hostname}`) &&
    // Nothing but the bare origin as typed: no trailing dot, slash or case.
    host === `https://${url.hostname}`
  );
}

/** A host as it is printed: no control character, no line break, bounded. */
const printable = (text: string) =>
  text.replace(/[^\x20-\x7e]/g, '?').slice(0, 200);

/** Provider refusals in a row after which the run stops. */
const MAX_CONSECUTIVE_REFUSALS = 3;

const RUNBOOK = 'docs/runbooks/posthog-deletion-drain.md';

export const DRAIN_USAGE = [
  'Usage: node -r ./scripts/register-swc-runtime.cjs scripts/posthog-deletion-drain.ts <mode> [options]',
  '',
  'Modes (each is a dry run unless --apply and --confirm-target are given):',
  '  status   print the numbers of the deletion queue; never writes',
  '  rearm    re-arm the rows the old code ended without a check (no call to the provider)',
  '  run      claim due rows and advance them at the provider (calls the provider)',
  '',
  'Options:',
  '  --apply                          do it; refused for status',
  '  --confirm-target=<hosts>/<database>',
  '                                   required with --apply: the target as the first line prints it',
  `  --max=<n>                        run only: at most n claims (default ${DRAIN_DEFAULT_MAX}, never more than ${DRAIN_MAX_CLAIMS})`,
  '  --project=<id>                   run only: the provider project id (else POSTHOG_PROJECT_ID)',
  '  --help                           print this text',
  '',
  'The connection string is read from MONGO_URI. The provider key is read from',
  'standard input only: piped, or typed at a hidden prompt. It is never taken from',
  'an argument, a file or the environment, and run --apply refuses to start while',
  'POSTHOG_PERSONAL_API_KEY is set.',
  '',
  `Steps and what each output means: ${RUNBOOK}`,
].join('\n');

const OUTCOME_ORDER: ReadonlyArray<
  [PosthogDeletionAdvanceOutcome | 'error', string]
> = [
  ['asked', 'asked'],
  ['waiting', 'waiting'],
  ['proven', 'proven'],
  ['closed_no_person_found', 'closed no person found'],
  [
    'closed_person_absent_events_unverified',
    'closed person gone, events unchecked',
  ],
  ['lost', 'lost'],
  ['error', 'error'],
];

const ERROR_CLASSES: readonly PosthogDeletionErrorClass[] = [
  'http_4xx',
  'http_5xx',
  'http_429',
  'timeout',
  'redirect',
  'unexpected_answer',
  'deletion_errors',
  'store',
  'other',
];

/** A name that could hold a secret: the value is refused, never read. */
const KEY_LIKE_NAME = /key|token|secret|passw|credential/i;
const VALUE_OPTIONS = ['confirm-target', 'max', 'project'] as const;

const refuse = (message: string): DrainParse => ({
  ok: false,
  help: false,
  message,
});

/**
 * Reads the arguments after the script name. A refusal is a fixed sentence: it
 * never repeats an argument, because the one that is wrong could be the key.
 */
export function parseDrainArgs(argv: readonly string[]): DrainParse {
  if (argv.length === 0) {
    return refuse('A mode is required: status, rearm or run.');
  }
  let mode: DrainMode | undefined;
  let apply = false;
  let confirmTarget: string | undefined;
  let project: string | undefined;
  let rawMax: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      return { ok: false, help: true, message: '' };
    }
    if (!arg.startsWith('--')) {
      if (mode === undefined && ['status', 'rearm', 'run'].includes(arg)) {
        mode = arg as DrainMode;
        continue;
      }
      return refuse(
        mode === undefined
          ? 'The mode must be status, rearm or run.'
          : 'Unexpected argument.',
      );
    }
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    if (KEY_LIKE_NAME.test(name)) {
      return refuse(
        'A key is never taken from an argument. Pipe it to standard input or type it at the hidden prompt.',
      );
    }
    if (name === 'apply' && equals === -1) {
      apply = true;
      continue;
    }
    if (!(VALUE_OPTIONS as readonly string[]).includes(name)) {
      return refuse('Unknown option.');
    }
    let value: string | undefined;
    if (equals !== -1) {
      value = arg.slice(equals + 1);
    } else {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        return refuse(`--${name} needs a value.`);
      }
      value = next;
      index += 1;
    }
    if (name === 'confirm-target') confirmTarget = value;
    else if (name === 'project') project = value.trim() || undefined;
    else rawMax = value;
  }

  if (mode === undefined) {
    return refuse('A mode is required: status, rearm or run.');
  }
  if (mode === 'status' && apply) {
    return refuse('status only reads: --apply is not accepted for it.');
  }
  if (rawMax !== undefined && mode !== 'run') {
    return refuse('--max applies to run only.');
  }
  let max = DRAIN_DEFAULT_MAX;
  if (rawMax !== undefined) {
    if (!/^\d+$/.test(rawMax) || Number(rawMax) < 1) {
      return refuse('--max must be a whole number of at least 1.');
    }
    max = Math.min(Number(rawMax), DRAIN_MAX_CLAIMS);
  }
  return {
    ok: true,
    options: {
      mode,
      apply,
      ...(confirmTarget !== undefined ? { confirmTarget } : {}),
      max,
      ...(project !== undefined ? { project } : {}),
    },
  };
}

function targetLabel(target: DrainTarget): string {
  return `${target.hosts.join(',')}/${target.database ?? 'test'}`;
}

/** The numbers of the queue, then what a re-arm would take now. */
async function printQueue(
  deps: DrainDeps,
  heading: string,
  includeRearmable: boolean,
): Promise<void> {
  const queue: PosthogPersonDeletionSummary = await deps.port.summarize(
    deps.now(),
  );
  const { out } = deps.write;
  out(heading);
  out(`  waiting: ${queue.waiting.count}`);
  out(
    `    oldest requested at: ${queue.waiting.oldestRequestedAt?.toISOString() ?? 'none'}`,
  );
  out(`    older than 14 days: ${queue.waiting.olderThan14Days}`);
  out(`    with errors: ${queue.waiting.withErrors}`);
  out(`    asked: ${queue.waiting.asked}`);
  out(`    not asked: ${queue.waiting.notAsked}`);
  out(`    no request date: ${queue.waiting.withoutRequestedAt}`);
  out(`  closed proven: ${queue.closed.proven}`);
  out(`  closed no person found: ${queue.closed.noPersonFound}`);
  out(
    `  closed person gone, events unchecked: ${queue.closed.personAbsentEventsUnverified}`,
  );
  out(`  closed unchecked: ${queue.closed.unchecked}`);
  out(`  failed: ${queue.failed}`);
  out(`  other: ${queue.other}`);
  if (includeRearmable) {
    const rearmable: PosthogPersonDeletionRearmCounts =
      await deps.port.countRearmable();
    out('rearmable now');
    out(`  failed: ${rearmable.failed}`);
    out(`  closed unchecked: ${rearmable.closedUnchecked}`);
  }
}

const rearmWords = (counts: PosthogPersonDeletionRearmCounts) =>
  `failed ${counts.failed}, closed unchecked ${counts.closedUnchecked}`;

/**
 * Runs the command once the arguments are parsed. Answers the exit code. Never
 * throws: a failing call is a fixed sentence, because its text could hold a
 * row id, the key or a connection detail.
 */
export async function runDrainCommand(
  options: DrainOptions,
  deps: DrainDeps,
): Promise<number> {
  const { out, err } = deps.write;
  const label = targetLabel(deps.target);
  const apply = options.apply;
  const state =
    options.mode === 'status'
      ? 'dry run, read only'
      : apply
        ? 'apply'
        : 'dry run';
  out(`target: ${label}`);
  // The key goes to this host, so every mode that could call it shows it.
  const providerHost = resolvePostHogApiHost(deps.env.POSTHOG_HOST);
  if (options.mode === 'run') out(`provider host: ${printable(providerHost)}`);
  out(`mode: ${options.mode} (${state})`);

  try {
    if (options.mode === 'status' && apply) {
      err('refused: status only reads; --apply is not accepted for it.');
      return DRAIN_EXIT.refused;
    }
    if (apply) {
      if (!deps.target.database) {
        err(
          'refused: apply needs the connection string to name its database; an implicit default is not safe.',
        );
        return DRAIN_EXIT.refused;
      }
      if (options.confirmTarget !== label) {
        err(`refused: apply requires --confirm-target=${label}.`);
        return DRAIN_EXIT.refused;
      }
    }

    if (options.mode === 'status') {
      await printQueue(deps, 'queue', true);
      return DRAIN_EXIT.done;
    }

    if (options.mode === 'rearm') {
      if (!apply) {
        const counts = await deps.port.countRearmable();
        out(`would re-arm: ${rearmWords(counts)}`);
        out(
          'dry run: nothing was written. Add --apply and --confirm-target to re-arm.',
        );
        return DRAIN_EXIT.done;
      }
      const counts = await deps.port.rearmUnchecked(deps.now());
      out(`re-armed: ${rearmWords(counts)}`);
      await printQueue(deps, 'queue after', true);
      return DRAIN_EXIT.done;
    }

    return await runClaims(options, deps);
  } catch {
    err('failed: a call to the store failed. No detail is printed.');
    return DRAIN_EXIT.failed;
  }
}

async function runClaims(
  options: DrainOptions,
  deps: DrainDeps,
): Promise<number> {
  const { out, err } = deps.write;
  const max = Math.min(Math.max(1, Math.floor(options.max)), DRAIN_MAX_CLAIMS);

  if (!options.apply) {
    const queue = await deps.port.summarize(deps.now());
    out(`waiting: ${queue.waiting.count}`);
    out(`would claim at most ${max} time(s). No key is read in a dry run.`);
    out(
      'dry run: nothing was claimed. Add --apply and --confirm-target to run.',
    );
    return DRAIN_EXIT.done;
  }

  // A stored key breaks the house rule, even an empty one: refuse before the
  // key is read, and say so without printing it.
  if (deps.env.POSTHOG_PERSONAL_API_KEY !== undefined) {
    err(
      'refused: POSTHOG_PERSONAL_API_KEY is set in the environment. The provider key must never be stored on the hosting platform; remove the variable and pipe the key to standard input instead.',
    );
    return DRAIN_EXIT.refused;
  }
  // The key is sent to the host the service resolves: check that one, from the
  // same source the service reads (the process environment).
  const providerHost = resolvePostHogApiHost(deps.env.POSTHOG_HOST);
  if (providerHost !== resolvePostHogApiHost(process.env.POSTHOG_HOST)) {
    err(
      'refused: POSTHOG_HOST in the environment handed to the command differs from the process environment the drain reads.',
    );
    return DRAIN_EXIT.refused;
  }
  if (!deps.checkHost(providerHost)) {
    err(
      `refused: POSTHOG_HOST resolves to ${printable(providerHost)}, which is not ${PROVIDER_API_HOSTS.join(' or ')}. The key is sent to that host, so it is not read.`,
    );
    return DRAIN_EXIT.refused;
  }
  if (
    deps.env.POSTHOG_HOST !== undefined &&
    deps.env.POSTHOG_HOST.trim() === ''
  ) {
    err(
      'refused: POSTHOG_HOST is set but empty. Unset it or name the provider host; the key is not read.',
    );
    return DRAIN_EXIT.refused;
  }
  const projectId = (
    options.project ??
    deps.env.POSTHOG_PROJECT_ID ??
    ''
  ).trim();
  if (!projectId) {
    err(
      'refused: the project id is missing. Set POSTHOG_PROJECT_ID or pass --project=<id>.',
    );
    return DRAIN_EXIT.refused;
  }

  // The only variable that holds the key for the run.
  let apiKey: string;
  try {
    apiKey = (await deps.readKey()).trim();
  } catch {
    err('failed: the key could not be read from standard input.');
    return DRAIN_EXIT.failed;
  }
  if (apiKey === '') {
    err(
      'refused: the key is empty. Pipe it to standard input or type it at the hidden prompt.',
    );
    return DRAIN_EXIT.refused;
  }
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    err(
      'refused: the key holds a character outside printable ASCII, so it is not a key.',
    );
    return DRAIN_EXIT.refused;
  }

  const outcomes = new Map<string, number>();
  const errorClasses = new Map<string, number>();
  let made = 0;
  let stopped = `reached --max ${max}`;
  let raised = false;
  let refusalsInARow = 0;

  for (let claim = 0; claim < max; claim += 1) {
    let result: PosthogDeletionClaimResult;
    try {
      result = await deps.advance(deps.now(), { apiKey, projectId });
    } catch {
      raised = true;
      stopped = 'a claim raised an error (no detail is printed)';
      break;
    }
    if (!result.claimed) {
      stopped = 'no row was due';
      break;
    }
    made += 1;
    const known = OUTCOME_ORDER.some(([outcome]) => outcome === result.outcome);
    const outcome = known ? result.outcome : 'error';
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    if (outcome === 'error') {
      const reported =
        result.outcome === 'error' ? String(result.errorClass) : 'other';
      const errorClass = (ERROR_CLASSES as readonly string[]).includes(reported)
        ? reported
        : 'other';
      errorClasses.set(errorClass, (errorClasses.get(errorClass) ?? 0) + 1);
      // A wrong or cut-short key refuses every claim, and each one would push
      // a row's back-off further: stop after a few in a row.
      refusalsInARow =
        errorClass === 'http_4xx' || errorClass === 'http_429'
          ? refusalsInARow + 1
          : 0;
      if (refusalsInARow >= MAX_CONSECUTIVE_REFUSALS) {
        stopped = 'repeated provider refusals';
        break;
      }
    } else {
      refusalsInARow = 0;
    }
  }

  out(`claims made: ${made}`);
  for (const [outcome, words] of OUTCOME_ORDER) {
    out(`  ${words}: ${outcomes.get(outcome) ?? 0}`);
    if (outcome === 'error') {
      for (const errorClass of ERROR_CLASSES) {
        const total = errorClasses.get(errorClass);
        if (total) out(`    error class ${errorClass}: ${total}`);
      }
    }
  }
  out(`stopped: ${stopped}`);

  const errors = outcomes.get('error') ?? 0;
  try {
    await printQueue(deps, 'queue after', false);
  } catch {
    err('failed: the numbers after could not be read. No detail is printed.');
    return DRAIN_EXIT.failed;
  }
  return raised || errors > 0 ? DRAIN_EXIT.failed : DRAIN_EXIT.done;
}
