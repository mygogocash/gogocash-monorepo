import * as http from 'http';
import { AddressInfo } from 'net';
import {
  Controller,
  Get,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
  OnModuleDestroy,
  Type,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DrainingExpressAdapter } from './draining-express-adapter';
import {
  GracefulDrainService,
  SHUTDOWN_DRAIN_TIMEOUT_MS,
} from './graceful-drain.service';
import { InflightRequests } from './inflight-requests';
import { ShutdownModule } from './shutdown.module';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// How long the handler keeps running after it is released. It stands in for a
// Mongo query still in flight when the close starts: without a drain, the
// socket teardown and the db close finish inside this window.
const IN_FLIGHT_MS = 250;

// Per-test record of what happened, in order.
let events: string[] = [];
let handlerStarted = deferred();
let releaseHandler = deferred();
let handlerFinished = deferred();

// What a request that arrives during the drain gets back.
interface PingResult {
  status?: number;
  connection?: string;
}

@Injectable()
class FakeDb implements OnApplicationShutdown {
  closed = false;

  onApplicationShutdown(): void {
    this.closed = true;
    events.push('db closed');
  }
}

// Stands in for analytics, FX persistence and the rate-limit store, which Nest
// tears down in onModuleDestroy, before the shutdown hooks run.
@Injectable()
class FakeStore implements OnModuleDestroy {
  detached = false;

  onModuleDestroy(): void {
    this.detached = true;
    events.push('store detached');
  }
}

@Controller()
class SlowController {
  constructor(
    private readonly db: FakeDb,
    private readonly store: FakeStore,
  ) {}

  @Get('slow')
  async slow(): Promise<{ ok: true }> {
    handlerStarted.resolve();
    try {
      await releaseHandler.promise;
      await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_MS));
      const db = this.db.closed ? 'closed' : 'open';
      const store = this.store.detached ? 'detached' : 'attached';
      const state = `db ${db}, store ${store}`;
      if (this.db.closed) {
        events.push(`handler threw: ${state}`);
        throw new Error('client was closed');
      }
      events.push(`handler done: ${state}`);
      return { ok: true };
    } finally {
      handlerFinished.resolve();
    }
  }

  @Get('ping')
  ping(): { ok: true } {
    return { ok: true };
  }
}

@Module({ controllers: [SlowController], providers: [FakeDb, FakeStore] })
class TestModule {}

function sendPing(port: number): Promise<PingResult> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, path: '/ping' },
      (response) => {
        response.resume();
        resolve({
          status: response.statusCode,
          connection: response.headers.connection,
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
}

// The edge drops the client, then the app starts closing. The handler is
// released just after that, while it is still running. With the drain module,
// the adapter's wait is wired the same way main.ts wires it, and a ping sent
// once the drain holds returns what the server answers during shutdown.
async function closeWhileSlowRequestRuns(
  withDrain: boolean,
): Promise<PingResult | undefined> {
  const adapter = new DrainingExpressAdapter();
  const imports: Type<unknown>[] = withDrain
    ? [ShutdownModule, TestModule]
    : [TestModule];
  const moduleRef = await Test.createTestingModule({ imports }).compile();
  const app = moduleRef.createNestApplication(adapter, {
    logger: false,
    return503OnClosing: true,
  });
  const drainStarted = deferred();
  if (withDrain) {
    adapter.waitForHandlers = () => {
      drainStarted.resolve();
      return app.get(GracefulDrainService).drain();
    };
  }
  await app.listen(0);
  const { port } = app.getHttpServer().address() as AddressInfo;

  const request = http.request({ host: '127.0.0.1', port, path: '/slow' });
  request.on('error', () => undefined); // a destroyed socket reports an error
  request.end();
  await handlerStarted.promise;

  request.destroy();
  const closing = app.close();
  releaseHandler.resolve();
  let ping: PingResult | undefined;
  if (withDrain) {
    // Sent only once beforeClose() holds the drain, so the handler still runs.
    await drainStarted.promise;
    ping = await sendPing(port);
  }
  await Promise.all([closing, handlerFinished.promise]);
  return ping;
}

describe('graceful drain on shutdown (#4193)', () => {
  beforeEach(() => {
    events = [];
    handlerStarted = deferred();
    releaseHandler = deferred();
    handlerFinished = deferred();
  });

  describe('without the drain module', () => {
    it("tears the store and the db down under the running handler (today's order)", async () => {
      await closeWhileSlowRequestRuns(false);

      expect(events).toEqual([
        'store detached',
        'db closed',
        'handler threw: db closed, store detached',
      ]);
    });
  });

  describe('with the drain module', () => {
    it('lets the handler finish with the db open and the store attached, before either is torn down', async () => {
      await closeWhileSlowRequestRuns(true);

      expect(events).toEqual([
        'handler done: db open, store attached',
        'store detached',
        'db closed',
      ]);
    });

    it('answers a request that arrives during the drain with 503 and connection: close', async () => {
      const ping = await closeWhileSlowRequestRuns(true);

      expect(ping).toEqual({ status: 503, connection: 'close' });
    });
  });
});

describe('GracefulDrainService at the timeout', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('logs exactly one warning when requests are still running at the timeout', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ShutdownModule],
    }).compile();
    const inflight = moduleRef.get(InflightRequests);
    const drain = moduleRef.get(GracefulDrainService);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    jest.useFakeTimers();
    inflight.begin();
    const closing = drain.drain();
    await jest.advanceTimersByTimeAsync(SHUTDOWN_DRAIN_TIMEOUT_MS);
    await closing;

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      `Shutdown: 1 request(s) still running after ${SHUTDOWN_DRAIN_TIMEOUT_MS} ms; closing anyway`,
    );
  });

  it('stays silent when the running request ends before the timeout', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ShutdownModule],
    }).compile();
    const inflight = moduleRef.get(InflightRequests);
    const drain = moduleRef.get(GracefulDrainService);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const end = inflight.begin();
    const closing = drain.drain();
    end();
    await closing;

    expect(warn).not.toHaveBeenCalled();
  });
});
