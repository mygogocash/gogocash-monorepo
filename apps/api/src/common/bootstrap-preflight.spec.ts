import { Logger } from '@nestjs/common';

import { runBootstrapPreflight } from './bootstrap-preflight';

/**
 * Pins the audit lines to the SHARED preflight rather than to one entry point.
 *
 * The placement is the property under test: src/worker.ts owns the withdrawal
 * crons, so an audit line added only to src/main.ts would describe the HTTP
 * service while the worker ran the very jobs the line exists to account for.
 * Both lines are also greppable single lines by contract — ops reads them out
 * of Railway deploy logs.
 */
describe('runBootstrapPreflight', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function loggedLines(): string[] {
    return logSpy.mock.calls
      .filter(([, context]) => context === 'Bootstrap')
      .map(([message]) => String(message));
  }

  it('given a boot > then logs the scheduler ownership audit line', () => {
    runBootstrapPreflight();
    expect(loggedLines()).toEqual(
      expect.arrayContaining([expect.stringContaining('scheduler-ownership')]),
    );
  });

  it('given a boot > then logs the payout validation mode', () => {
    runBootstrapPreflight();
    expect(loggedLines()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^payout-validation mode=(enforce|shadow) config=(unset|empty|known|unrecognized)$/,
        ),
      ]),
    );
  });

  it('given a boot > then every audit line is a single greppable line', () => {
    runBootstrapPreflight();
    const lines = loggedLines();
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(line).not.toContain('\n');
    }
  });
});
