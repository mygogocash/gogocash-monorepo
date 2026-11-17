import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

/**
 * The six levels Nest's `Logger` has. Each exists twice: on an instance
 * (`new Logger('x').fatal(...)`, which a spy on `Logger.prototype` sees) and
 * as a static (`Logger.fatal(...)`, which goes to Nest's static logger and a
 * prototype spy never sees).
 */
const NEST_LEVELS = [
  'log',
  'error',
  'warn',
  'debug',
  'verbose',
  'fatal',
] as const;

/** The `console` methods that print a line. */
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** Where Nest's `ConsoleLogger` and any direct write end up. */
const STREAMS = ['stdout', 'stderr'] as const;

export type LoggedCall = {
  /** Where the call went, for example `Logger.prototype.fatal` or `console.log`. */
  via: string;
  args: unknown[];
};

export type EveryLogCapture = {
  /**
   * Every Nest level and `console` call since the capture began, in order.
   * Stream writes are not in here, so a test can compare this list exactly.
   */
  calls: readonly LoggedCall[];
  /** Every `process.stdout.write` and `process.stderr.write` as text, in order. */
  writes: readonly string[];
  /**
   * One line per call: where it went, then its arguments dumped with
   * `util.inspect` at depth 10 (counted from the argument list), with no
   * string or list cut short. Then, so a text that `util.inspect` escapes (one
   * with a newline, a backslash, or all three quote kinds) is still found,
   * every string argument, the message and stack of every `Error` argument,
   * and every stream write, raw.
   * Raw means at the top of the argument list only: a text nested in an
   * object or in an `Error`'s `cause` is found only as `util.inspect` prints
   * it (see "Not seen" on `captureEveryLog`). `JSON.stringify` shows an
   * `Error` as `{}`.
   */
  dump(): string;
  /** Puts every method back. Call it in `finally`. */
  restore(): void;
};

function rawTextOf(args: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const arg of args) {
    if (typeof arg === 'string') out.push(arg);
    else if (arg instanceof Error) out.push(arg.message, arg.stack ?? '');
  }
  return out;
}

/**
 * Silences and records what a test could log: the six Nest levels on
 * `Logger.prototype` AND on the static `Logger`, `console.log`, `info`,
 * `warn`, `error` and `debug`, and what is written to `process.stdout` and
 * `process.stderr`. A test that proves a value is never logged searches
 * `dump()`, never one level or a `JSON.stringify` of the calls.
 *
 * Not seen: `console.trace`, `table`, `dir`, `group` and `assert`; a value
 * nested deeper than 10 levels (it prints as `[Object]`); output that never
 * passes through these (a child process, a file); and, inside a nested object
 * or an `Error`'s `cause`, a text with a newline, a backslash, or all three
 * quote kinds (single, double and backtick). The raw pass reads only the top
 * of the argument list (a string, a top-level `Error`'s message and stack) and
 * the stream writes. `util.inspect` escapes a newline and a backslash, and a
 * quote only when the text holds all three kinds (otherwise it picks the quote
 * that needs no escape), and it indents a nested stack, so such a text is not
 * found as written. A one-line phrase with no backslash and one or two quote
 * kinds is found nested. To prove a nested value is never logged, plant a
 * one-line phrase with no quote or backslash in it. Prove a new "never
 * logged" test with a mutant for each channel that matters to it.
 */
export function captureEveryLog(): EveryLogCapture {
  const calls: LoggedCall[] = [];
  const writes: string[] = [];
  const spies: jest.SpyInstance[] = [];
  const hear =
    (via: string) =>
    (...args: unknown[]): void => {
      calls.push({ via, args });
    };
  for (const level of NEST_LEVELS) {
    spies.push(
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation(hear(`Logger.prototype.${level}`)),
      jest.spyOn(Logger, level).mockImplementation(hear(`Logger.${level}`)),
    );
  }
  for (const method of CONSOLE_METHODS) {
    spies.push(
      jest.spyOn(console, method).mockImplementation(hear(`console.${method}`)),
    );
  }
  for (const name of STREAMS) {
    spies.push(
      jest.spyOn(process[name], 'write').mockImplementation(((
        chunk: unknown,
        ...rest: unknown[]
      ) => {
        writes.push(
          typeof chunk === 'string'
            ? chunk
            : Buffer.from(chunk as Uint8Array).toString('utf8'),
        );
        // A real write answers a callback it was given, so code that waits
        // for it goes on.
        const done = rest.find((arg) => typeof arg === 'function') as
          (() => void) | undefined;
        done?.();
        return true;
      }) as never),
    );
  }
  return {
    calls,
    writes,
    dump: () =>
      [
        ...calls.map(
          (call) =>
            `${call.via} ${inspect(call.args, {
              depth: 10,
              maxArrayLength: null,
              maxStringLength: null,
              breakLength: Infinity,
            })}`,
        ),
        ...calls.flatMap((call) => rawTextOf(call.args)),
        ...writes,
      ].join('\n'),
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
