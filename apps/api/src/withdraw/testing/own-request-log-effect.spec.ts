import { ownRequestLogs } from './own-request-log-effect';

const OWN = { method: 'POST', path: '/withdraw/bank-transfer' };

/** An effect source that answers the calls it was given. */
const sourceOf = (calls: unknown[]) => ({
  begin: () => undefined,
  end: () => calls,
});

const error = (line: string) => ({
  via: 'Logger.prototype.error',
  args: [line, 'SomeError: stack header'],
});

describe('ownRequestLogs (#7895 CR3)', () => {
  it('keeps the error line of the step own request, with its stack', async () => {
    const own = error('POST /withdraw/bank-transfer -> 400: Refused');
    const source = ownRequestLogs(sourceOf([own]), () => OWN);
    await source.begin();
    expect(await source.end()).toEqual([own]);
  });

  it('drops the line of another request the app answered meanwhile', async () => {
    const stray = error(
      'POST /claude/agent-view -> 404: Cannot POST /claude/agent-view',
    );
    const own = error('POST /withdraw/bank-transfer -> 400: Refused');
    const source = ownRequestLogs(sourceOf([stray, own]), () => OWN);
    expect(await source.end()).toEqual([own]);
  });

  it('drops a line for the same path under another method', async () => {
    const stray = error('GET /withdraw/bank-transfer -> 404: Cannot GET');
    const source = ownRequestLogs(sourceOf([stray]), () => OWN);
    expect(await source.end()).toEqual([]);
  });

  it('drops a foreign refusal logged at warn, and keeps the own one', async () => {
    const stray = {
      via: 'Logger.prototype.warn',
      args: ['PUT /other -> 413 entity.too.large'],
    };
    const own = {
      via: 'Logger.prototype.warn',
      args: ['POST /withdraw/bank-transfer -> 400 entity.parse.failed'],
    };
    const source = ownRequestLogs(sourceOf([stray, own]), () => OWN);
    expect(await source.end()).toEqual([own]);
  });

  it('keeps every log that is not a request line', async () => {
    const calls = [
      {
        via: 'Logger.prototype.error',
        args: ['Withdrawal blocked: no FeeRate document configured.'],
      },
      { via: 'console.log', args: [{ POST: '/claude/agent-view -> 404' }] },
      { via: 'Logger.prototype.warn', args: [] },
    ];
    const source = ownRequestLogs(sourceOf(calls), () => OWN);
    expect(await source.end()).toEqual(calls);
  });

  it('compares the path without its query string', async () => {
    const own = error('POST /withdraw/bank-transfer?x=1 -> 400: Refused');
    const source = ownRequestLogs(sourceOf([own]), () => OWN);
    expect(await source.end()).toEqual([own]);
  });

  it('reads the step own request when the step ends, not when it was built', async () => {
    let current = OWN;
    const first = error('POST /withdraw/bank-transfer -> 400: Refused');
    const second = error('PATCH /withdraw/payout-details -> 400: Refused');
    const source = ownRequestLogs(sourceOf([first, second]), () => current);
    expect(await source.end()).toEqual([first]);
    current = { method: 'PATCH', path: '/withdraw/payout-details' };
    expect(await source.end()).toEqual([second]);
  });
});
