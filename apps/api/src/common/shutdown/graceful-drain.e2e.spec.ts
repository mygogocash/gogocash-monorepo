import * as http from 'http';
import { AddressInfo } from 'net';
import {
  Controller,
  Get,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
  Type,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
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

@Injectable()
class FakeDb implements OnApplicationShutdown {
  closed = false;

  onApplicationShutdown(): void {
    this.closed = true;
    events.push('db closed');
  }
}

@Controller()
class SlowController {
  constructor(private readonly db: FakeDb) {}

  @Get('slow')
  async slow(): Promise<{ ok: true }> {
    handlerStarted.resolve();
    try {
      await releaseHandler.promise;
      await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_MS));
      if (this.db.closed) {
        events.push('handler read a closed db');
        throw new Error('client was closed');
      }
      events.push('handler finished reading db');
      return { ok: true };
    } finally {
      handlerFinished.resolve();
    }
  }
}

@Module({ controllers: [SlowController], providers: [FakeDb] })
class TestModule {}

// The edge drops the client, then the app starts closing. The handler is
// released just after that, while it is still running.
async function closeWhileSlowRequestRuns(
  imports: Type<unknown>[],
): Promise<void> {
  const moduleRef = await Test.createTestingModule({ imports }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0);
  const { port } = app.getHttpServer().address() as AddressInfo;

  const request = http.request({ host: '127.0.0.1', port, path: '/slow' });
  request.on('error', () => undefined); // a destroyed socket reports an error
  request.end();
  await handlerStarted.promise;

  request.destroy();
  const closing = app.close();
  releaseHandler.resolve();
  await Promise.all([closing, handlerFinished.promise]);
}

describe('graceful drain on shutdown (#4193)', () => {
  beforeEach(() => {
    events = [];
    handlerStarted = deferred();
    releaseHandler = deferred();
    handlerFinished = deferred();
  });

  describe('without the drain module', () => {
    it("closes the db under the running handler (today's order)", async () => {
      await closeWhileSlowRequestRuns([TestModule]);

      expect(events).toEqual(['db closed', 'handler read a closed db']);
    });
  });

  describe('with the drain module', () => {
    it('lets the handler read the db before the db closes, without a throw', async () => {
      await closeWhileSlowRequestRuns([ShutdownModule, TestModule]);

      expect(events).toEqual(['handler finished reading db', 'db closed']);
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
    const closing = drain.beforeApplicationShutdown('SIGTERM');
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
    const closing = drain.beforeApplicationShutdown('SIGTERM');
    end();
    await closing;

    expect(warn).not.toHaveBeenCalled();
  });
});
