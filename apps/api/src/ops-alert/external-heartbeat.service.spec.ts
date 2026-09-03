import { ExternalHeartbeatService } from './external-heartbeat.service';

const URL_KEY = 'env.OPS_HEARTBEAT_PING_URL';
const PING_URL = 'https://hc-ping.test/1b4e28ba-2fa1-11d2-883f-0016d3cca427';

function build(url?: string) {
  const config = { get: (key: string) => (key === URL_KEY ? url : undefined) };
  return new ExternalHeartbeatService(config as never);
}

/**
 * The outside half of the dead man's switch.
 *
 * Every other alarm in this module is sent BY the machine it reports on, so a
 * dead worker takes its own alarm with it. This ping inverts that: an outside
 * service expects to hear from us daily, and raises the alarm when it does not.
 * Silence is the signal, which is why almost every test here is about NOT
 * pinging.
 */
describe('ExternalHeartbeatService', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as never;
  });

  it('pings the configured url', async () => {
    await expect(build(PING_URL).ping()).resolves.toBe('pinged');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(PING_URL);
    expect(init.method).toBe('POST');
  });

  /**
   * Unconfigured is the DEFAULT, including every developer machine. A ping from
   * a laptop would tell the monitor production is alive when it is not — the
   * exact false reassurance this whole mechanism exists to prevent.
   */
  it('does nothing when no url is configured', async () => {
    for (const value of [undefined, '', '   ']) {
      await expect(build(value).ping()).resolves.toBe('skipped');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /**
   * A plain-http or malformed url is a configuration mistake, not a reason to
   * send a credential-bearing request somewhere unverified.
   */
  it('refuses a url that is not https', async () => {
    for (const value of ['http://hc-ping.test/abc', 'not-a-url', 'ftp://x/y']) {
      await expect(build(value).ping()).resolves.toBe('skipped');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /**
   * The ping is the LAST thing in a job whose real work is already done. It
   * must never be able to undo that — a thrown error here would surface as a
   * failed digest tick and, worse, could mark the note unsent.
   */
  it('never throws, whatever the network does', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(build(PING_URL).ping()).resolves.toBe('failed');

    fetchMock.mockResolvedValue({ ok: false, status: 502 });
    await expect(build(PING_URL).ping()).resolves.toBe('failed');
  });

  /** Gives up rather than hanging a scheduled job on a wedged connection. */
  it('bounds the request with a timeout', async () => {
    await build(PING_URL).ping();

    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  /**
   * The url IS the credential — anyone holding it can fake an "alive" ping and
   * silence the alarm. Logs are the likeliest place for it to leak, so the
   * service is built never to put it there.
   */
  it('keeps the url out of its logs', async () => {
    fetchMock.mockRejectedValue(new Error(`connect to ${PING_URL} refused`));
    const service = build(PING_URL);
    const written: string[] = [];
    jest
      .spyOn(service['logger'], 'warn')
      .mockImplementation((m: unknown) => void written.push(String(m)));

    await service.ping();

    expect(written.length).toBeGreaterThan(0);
    for (const line of written) {
      expect(line).not.toContain('1b4e28ba');
      expect(line).not.toContain(PING_URL);
    }
  });
});
