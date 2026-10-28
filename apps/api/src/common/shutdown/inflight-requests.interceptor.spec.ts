import { CallHandler, ExecutionContext } from '@nestjs/common';
import {
  defer,
  finalize,
  interval,
  lastValueFrom,
  Observable,
  tap,
} from 'rxjs';
import { InflightRequests } from './inflight-requests';
import { InflightRequestsInterceptor } from './inflight-requests.interceptor';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function contextOf(type: string): ExecutionContext {
  return { getType: () => type } as ExecutionContext;
}

// Lets a real timer pass, so an interval handler emits a few times.
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('InflightRequestsInterceptor', () => {
  it('counts a promise handler until it settles', async () => {
    const inflight = new InflightRequests();
    const interceptor = new InflightRequestsInterceptor(inflight);
    const handler = deferred<string>();
    const next: CallHandler = { handle: () => defer(() => handler.promise) };

    const response = lastValueFrom(
      interceptor.intercept(contextOf('http'), next),
    );
    expect(inflight.count).toBe(1);

    handler.resolve('ok');
    await expect(response).resolves.toBe('ok');
    expect(inflight.count).toBe(0);
  });

  it('passes a non-http context straight through without counting it', () => {
    const inflight = new InflightRequests();
    const interceptor = new InflightRequestsInterceptor(inflight);
    const handled = new Observable<string>(() => undefined);
    const next: CallHandler = { handle: () => handled };

    expect(interceptor.intercept(contextOf('rpc'), next)).toBe(handled);
    expect(inflight.count).toBe(0);
  });

  it('cancels an Observable handler the caller unsubscribes early, and stops counting it', async () => {
    const inflight = new InflightRequests();
    const interceptor = new InflightRequestsInterceptor(inflight);
    let emissions = 0;
    let torn = false;
    const handled = interval(10).pipe(
      tap(() => {
        emissions += 1;
      }),
      finalize(() => {
        torn = true;
      }),
    );
    const next: CallHandler = { handle: () => handled };

    const subscription = interceptor
      .intercept(contextOf('http'), next)
      .subscribe();
    await wait(35);
    expect(emissions).toBeGreaterThan(0);
    expect(inflight.count).toBe(1);

    subscription.unsubscribe();
    expect(inflight.count).toBe(0);
    expect(torn).toBe(true);

    const seen = emissions;
    await wait(35);
    expect(emissions).toBe(seen);
  });

  it('ends the count when the handler errors', async () => {
    const inflight = new InflightRequests();
    const interceptor = new InflightRequestsInterceptor(inflight);
    const handler = deferred<string>();
    const next: CallHandler = { handle: () => defer(() => handler.promise) };

    const response = lastValueFrom(
      interceptor.intercept(contextOf('http'), next),
    );
    expect(inflight.count).toBe(1);

    handler.reject(new Error('boom'));
    await expect(response).rejects.toThrow('boom');
    expect(inflight.count).toBe(0);
  });
});
