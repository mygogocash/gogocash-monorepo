import { InflightRequests } from './inflight-requests';

describe('InflightRequests', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('counts a request from begin until its end', () => {
    const inflight = new InflightRequests();

    const end = inflight.begin();
    expect(inflight.count).toBe(1);

    end();
    expect(inflight.count).toBe(0);
  });

  it('ends each request once, however often its end is called', () => {
    const inflight = new InflightRequests();
    const first = inflight.begin();
    inflight.begin();

    first();
    first();

    expect(inflight.count).toBe(1);
  });

  it('resolves at once when nothing is running', async () => {
    const inflight = new InflightRequests();

    await expect(inflight.drain(25_000)).resolves.toEqual({
      drained: true,
      remaining: 0,
    });
  });

  it('resolves drained when the last running request ends before the timeout', async () => {
    const inflight = new InflightRequests();
    const end = inflight.begin();
    const drained = inflight.drain(25_000);

    end();

    await expect(drained).resolves.toEqual({ drained: true, remaining: 0 });
  });

  it('gives up at the timeout and reports what is still running', async () => {
    jest.useFakeTimers();
    const inflight = new InflightRequests();
    inflight.begin();
    const drained = inflight.drain(1_000);

    await jest.advanceTimersByTimeAsync(1_000);

    await expect(drained).resolves.toEqual({ drained: false, remaining: 1 });
  });

  it('does not keep the process alive while it waits', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const inflight = new InflightRequests();
    const end = inflight.begin();
    const drained = inflight.drain(1_000);

    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 1_000);
    const timer = setTimeoutSpy.mock.results[0]?.value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);

    end();
    await expect(drained).resolves.toEqual({ drained: true, remaining: 0 });
  });
});
