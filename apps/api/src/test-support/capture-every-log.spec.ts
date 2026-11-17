import { Logger } from '@nestjs/common';

import { captureEveryLog } from './capture-every-log';

/**
 * The capture a "never logged" test relies on has to see every way a value
 * can reach a log, or that test passes for the wrong reason (#6665 review
 * R2-5). Each case logs a known phrase one way and expects the dump to hold it.
 */
const PHRASE = 'violet-ledger-phrase';
const NEST_LEVELS = [
  'log',
  'error',
  'warn',
  'debug',
  'verbose',
  'fatal',
] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/**
 * Calls one level by name. Nest overloads each level a different way, so
 * TypeScript cannot call a union of them directly.
 */
function logAt(
  target: Logger | typeof Logger,
  level: (typeof NEST_LEVELS)[number],
  message: unknown,
): void {
  (target as unknown as Record<string, (message: unknown) => void>)[level](
    message,
  );
}

/**
 * The 19 methods as they are when this file loads, before any test in it has
 * made a capture. A `restore()` that leaves a spy behind leaks it into every
 * later test, so originals read inside the last test would already be those
 * spies and could not tell (#6717 review F1).
 */
const ORIGINALS = {
  prototype: NEST_LEVELS.map((level) => Logger.prototype[level]),
  statics: NEST_LEVELS.map((level) => Logger[level]),
  console: CONSOLE_METHODS.map((method) => console[method]),
  stdout: process.stdout.write,
  stderr: process.stderr.write,
};

describe('captureEveryLog', () => {
  // A capture that was never restored must not reach the next test.
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(NEST_LEVELS)(
    'sees the phrase at %s on an instance, and records where it went',
    (level) => {
      const capture = captureEveryLog();
      try {
        logAt(new Logger('SomeService'), level, PHRASE);
        expect(capture.dump()).toContain(PHRASE);
        expect(capture.calls).toEqual([
          { via: `Logger.prototype.${level}`, args: [PHRASE] },
        ]);
      } finally {
        capture.restore();
      }
    },
  );

  it.each(NEST_LEVELS)(
    'sees the phrase at %s through the static Logger, which a prototype spy never sees',
    (level) => {
      const capture = captureEveryLog();
      try {
        logAt(Logger, level, PHRASE);
        expect(capture.dump()).toContain(PHRASE);
        expect(capture.calls).toEqual([
          { via: `Logger.${level}`, args: [PHRASE] },
        ]);
      } finally {
        capture.restore();
      }
    },
  );

  it.each(CONSOLE_METHODS)('sees the phrase through console.%s', (method) => {
    const capture = captureEveryLog();
    try {
      console[method](PHRASE);
      expect(capture.dump()).toContain(PHRASE);
      expect(capture.calls).toEqual([
        { via: `console.${method}`, args: [PHRASE] },
      ]);
    } finally {
      capture.restore();
    }
  });

  it('sees the phrase inside an Error, which JSON.stringify prints as {}', () => {
    const capture = captureEveryLog();
    try {
      new Logger('SomeService').error(new Error(PHRASE));
      expect(
        JSON.stringify(capture.calls.map((call) => call.args)),
      ).not.toContain(PHRASE);
      expect(capture.dump()).toContain(PHRASE);
    } finally {
      capture.restore();
    }
  });

  it('sees the phrase in an Error cause and in an object nested ten levels deep', () => {
    const capture = captureEveryLog();
    try {
      // `words` sits in the tenth object below the argument list, the last
      // level `depth: 10` prints.
      const nested = Array.from({ length: 9 }).reduceRight<unknown>(
        (inner) => ({ inner }),
        { words: PHRASE },
      );
      console.warn('x', nested);
      new Logger('SomeService').error(
        Object.assign(new Error('outer'), { cause: new Error(PHRASE) }),
      );
      const dump = capture.dump();
      expect(dump.split(PHRASE).length - 1).toBe(2);
    } finally {
      capture.restore();
    }
  });

  it('sees a long phrase whole, and the last of a long list', () => {
    const capture = captureEveryLog();
    try {
      const long = `${'x'.repeat(20_000)}${PHRASE}`;
      console.log(
        long,
        Array.from({ length: 300 }, (_, i) => i),
        PHRASE,
      );
      const dump = capture.dump();
      expect(dump).toContain(long);
      expect(dump).toContain('299');
    } finally {
      capture.restore();
    }
  });

  it('sees what is written to process.stdout and process.stderr, as text, and answers the write callback', () => {
    const capture = captureEveryLog();
    try {
      let answered = 0;
      process.stdout.write(`${PHRASE} out\n`, () => {
        answered += 1;
      });
      process.stderr.write(Buffer.from(`${PHRASE} err`));
      expect(capture.writes).toEqual([`${PHRASE} out\n`, `${PHRASE} err`]);
      expect(capture.dump()).toContain(`${PHRASE} out`);
      expect(capture.dump()).toContain(`${PHRASE} err`);
      expect(answered).toBe(1);
      // Writes are kept apart, so a test can compare the logger calls exactly.
      expect(capture.calls).toEqual([]);
    } finally {
      capture.restore();
    }
  });

  it('finds a text that util.inspect escapes: a newline, a backslash and a quote', () => {
    const capture = captureEveryLog();
    try {
      const awkward = `first line\nsecond "line" with a \\ slash`;
      console.log(awkward);
      new Logger('SomeService').error(new Error(awkward));
      const dump = capture.dump();
      expect(dump).toContain(awkward);
      // Raw for the string, raw for the Error message and again in its stack.
      // The inspect part prints each with the newline escaped, so it cannot
      // hold them: only the raw part can.
      expect(dump.split(awkward).length - 1).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(dump.split('\n')[0])).not.toContain(awkward);
    } finally {
      capture.restore();
    }
  });

  it('puts every method back, so a later test logs for real', () => {
    const capture = captureEveryLog();
    try {
      expect(jest.isMockFunction(Logger.prototype.fatal)).toBe(true);
      expect(jest.isMockFunction(Logger.fatal)).toBe(true);
      expect(jest.isMockFunction(console.log)).toBe(true);
      expect(jest.isMockFunction(process.stdout.write)).toBe(true);
    } finally {
      capture.restore();
    }
    // Every one of the 19 methods the capture spies on is the method it was
    // when this file loaded, and none is a mock any longer.
    NEST_LEVELS.forEach((level, index) => {
      expect(Logger.prototype[level]).toBe(ORIGINALS.prototype[index]);
      expect(Logger[level]).toBe(ORIGINALS.statics[index]);
      expect(jest.isMockFunction(Logger.prototype[level])).toBe(false);
      expect(jest.isMockFunction(Logger[level])).toBe(false);
    });
    CONSOLE_METHODS.forEach((method, index) => {
      expect(console[method]).toBe(ORIGINALS.console[index]);
      expect(jest.isMockFunction(console[method])).toBe(false);
    });
    expect(process.stdout.write).toBe(ORIGINALS.stdout);
    expect(process.stderr.write).toBe(ORIGINALS.stderr);
    expect(jest.isMockFunction(process.stdout.write)).toBe(false);
    expect(jest.isMockFunction(process.stderr.write)).toBe(false);
  });
});
