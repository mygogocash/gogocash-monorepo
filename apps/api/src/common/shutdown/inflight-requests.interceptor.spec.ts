import { CallHandler, ExecutionContext } from '@nestjs/common';
import { defer, lastValueFrom, Observable } from 'rxjs';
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

// Lets RxJS and promise callbacks queued so far run.
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('InflightRequestsInterceptor', () => {
  it('counts an http handler until its promise settles', async () => {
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

  it('keeps counting a handler after its caller unsubscribes, until the handler settles', async () => {
    const inflight = new InflightRequests();
    const interceptor = new InflightRequestsInterceptor(inflight);
    const handler = deferred<string>();
    const next: CallHandler = { handle: () => defer(() => handler.promise) };

    const subscription = interceptor
      .intercept(contextOf('http'), next)
      .subscribe();
    subscription.unsubscribe();
    expect(inflight.count).toBe(1);

    handler.resolve('ok');
    await settle();
    expect(inflight.count).toBe(0);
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
