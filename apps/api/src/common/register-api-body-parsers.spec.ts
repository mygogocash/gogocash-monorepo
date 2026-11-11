import { EventEmitter } from 'node:events';
import { gzipSync } from 'node:zlib';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { ExpressAdapter } from '@nestjs/platform-express';
import {
  ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
  ADMIN_V2_MEMBER_MERGE_PATH,
  ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_SWITCH,
  ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX,
  ADMIN_V2_PROBLEM_REPORTS_PATH,
} from '@gogocash/contracts';
import request from 'supertest';

import { EMAIL_ATTACHMENT_SEND_BUDGET_MS } from '../email/email.service';

import {
  MEMBER_MERGE_JSON_LIMIT_BYTES,
  MEMBER_MERGE_MAX_CONCURRENT_PARSES,
  MEMBER_MERGE_PARSE_SLOT_LIMIT_MS,
  PROBLEM_REPORT_JSON_LIMIT_BYTES,
  PROBLEM_REPORT_MAX_CONCURRENT_PARSES,
  PROBLEM_REPORT_PARSE_SLOT_LIMIT_MS,
  memberMergeJsonLimitApplies,
  memberMergeJsonParser,
  memberMergeParseSlots,
  problemReportJsonLimitApplies,
  problemReportParseSlots,
  registerApiBodyParsers,
} from './register-api-body-parsers';

/** Mirrors NestExpressApplication: use() and useBodyParser() mount at once. */
function registrarFor(
  expressApp: express.Express,
  adapter: ExpressAdapter,
): Parameters<typeof registerApiBodyParsers>[0] {
  return {
    use: (...args: Parameters<express.Express['use']>) => {
      expressApp.use(...args);
      return undefined as never;
    },
    useBodyParser: (type, options) => {
      adapter.useBodyParser(type, true, options);
      return undefined as never;
    },
  };
}

describe('member-merge JSON limit (#5129)', () => {
  it("covers the contract's largest write with room for JSON escaping", () => {
    // If the contract allows more or larger pictures, this fails first, so
    // the limit is resized on purpose and not found by a 413 in the admin.
    const base64Chars =
      Math.ceil(ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES / 3) * 4;
    // Every text field at its maximum, every character \u-escaped (6 bytes).
    const textFieldBytes =
      6 *
      (ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH +
        ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH +
        ADMIN_V2_MEMBER_MERGE_MAX_PICTURES *
          ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH);
    const keysIdsAndPunctuation = 4 * 1024;
    const worstCase =
      ADMIN_V2_MEMBER_MERGE_MAX_PICTURES * base64Chars +
      textFieldBytes +
      keysIdsAndPunctuation;

    expect(worstCase).toBeLessThan(MEMBER_MERGE_JSON_LIMIT_BYTES);
  });

  it('stays at 6 MiB: a larger limit is a security review, not a drive-by', () => {
    expect(MEMBER_MERGE_JSON_LIMIT_BYTES).toBe(6 * 1024 * 1024);
  });

  const mergeWrite = (
    overrides: Partial<{
      method: string;
      path: string;
      headers: Record<string, string>;
    }> = {},
  ) => ({
    method: 'POST',
    path: ADMIN_V2_MEMBER_MERGE_PATH,
    headers: {},
    ...overrides,
  });
  const localEnv = {
    NODE_ENV: 'test',
    MEMBER_MERGE_ENABLED: '1',
  } as NodeJS.ProcessEnv;
  const deployedEnv = {
    NODE_ENV: 'production',
    ADMIN_FORWARDER_SECRET: 'secret',
    MEMBER_MERGE_ENABLED: '1',
  } as NodeJS.ProcessEnv;

  it('applies only while merging is switched on: the literal 1, read from the contract switch', () => {
    expect(ADMIN_V2_MEMBER_MERGE_SWITCH).toBe('MEMBER_MERGE_ENABLED');
    expect(
      memberMergeJsonLimitApplies(mergeWrite(), {
        NODE_ENV: 'test',
        [ADMIN_V2_MEMBER_MERGE_SWITCH]: '1',
      } as NodeJS.ProcessEnv),
    ).toBe(true);
    for (const value of [
      undefined,
      '',
      '0',
      'true',
      'TRUE',
      'yes',
      ' 1 ',
      '1 ',
      '01',
    ]) {
      const env = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
      if (value !== undefined) env[ADMIN_V2_MEMBER_MERGE_SWITCH] = value;
      expect(memberMergeJsonLimitApplies(mergeWrite(), env)).toBe(false);
    }
    // Off wins over a correct forwarder header on a deployed API.
    expect(
      memberMergeJsonLimitApplies(
        mergeWrite({ headers: { 'x-admin-forwarder': 'secret' } }),
        { ...deployedEnv, MEMBER_MERGE_ENABLED: '0' } as NodeJS.ProcessEnv,
      ),
    ).toBe(false);
  });

  it('applies to the exact merge write only', () => {
    expect(memberMergeJsonLimitApplies(mergeWrite(), localEnv)).toBe(true);
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'post']) {
      expect(
        memberMergeJsonLimitApplies(mergeWrite({ method }), localEnv),
      ).toBe(false);
    }
    for (const path of [
      `${ADMIN_V2_MEMBER_MERGE_PATH}/`,
      `${ADMIN_V2_MEMBER_MERGE_PATH}/preview`,
      ADMIN_V2_MEMBER_MERGE_PATH.toUpperCase(),
      '/admin/member-merges-x',
      '/echo',
    ]) {
      expect(memberMergeJsonLimitApplies(mergeWrite({ path }), localEnv)).toBe(
        false,
      );
    }
  });

  it('on a deployed API, applies only with the admin forwarder secret', () => {
    expect(memberMergeJsonLimitApplies(mergeWrite(), deployedEnv)).toBe(false);
    expect(
      memberMergeJsonLimitApplies(
        mergeWrite({ headers: { 'x-admin-forwarder': 'wrong' } }),
        deployedEnv,
      ),
    ).toBe(false);
    expect(
      memberMergeJsonLimitApplies(
        mergeWrite({ headers: { 'x-admin-forwarder': 'secret' } }),
        deployedEnv,
      ),
    ).toBe(true);
  });

  it('fails closed when a deployed API has no forwarder secret', () => {
    expect(
      memberMergeJsonLimitApplies(mergeWrite(), {
        NODE_ENV: 'production',
      } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      memberMergeJsonLimitApplies(mergeWrite(), {
        NODE_ENV: 'test',
        RAILWAY_SERVICE_NAME: 'gogocash-api',
      } as NodeJS.ProcessEnv),
    ).toBe(false);
  });
});

/**
 * #5710 E4: `POST /admin/problem-reports` may carry a masked screenshot of up
 * to 2 MiB, sent as base64 in a data URL in the JSON body. That is more than
 * the 256 KB every other JSON route reads, so this one route reads 3 MiB.
 */
describe('problem-report JSON limit (#5710 E4)', () => {
  it("covers the contract's largest send with room for JSON escaping", () => {
    // If the contract allows a larger picture or report, this fails first, so
    // the limit is resized on purpose and not found by a 413 in the admin.
    const base64Chars =
      Math.ceil(ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES / 3) * 4;
    // The report at its cap and the three facts at their longest (a route of
    // 200, an error code of 64, a request id of 64), every character
    // \u-escaped (6 bytes).
    const textBytes =
      6 * (ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS + 200 + 64 + 64);
    const keysAndPunctuation = 4 * 1024;
    const worstCase =
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX.length +
      base64Chars +
      textBytes +
      keysAndPunctuation;

    expect(worstCase).toBeLessThan(PROBLEM_REPORT_JSON_LIMIT_BYTES);
  });

  it('stays at 3 MiB: a larger limit is a security review, not a drive-by', () => {
    expect(PROBLEM_REPORT_JSON_LIMIT_BYTES).toBe(3 * 1024 * 1024);
  });

  const send = (
    overrides: Partial<{
      method: string;
      path: string;
      headers: Record<string, string>;
    }> = {},
  ) => ({
    method: 'POST',
    path: ADMIN_V2_PROBLEM_REPORTS_PATH,
    headers: {},
    ...overrides,
  });
  const localEnv = {
    NODE_ENV: 'test',
    PROBLEM_REPORT_LARGE_BODY: '1',
  } as NodeJS.ProcessEnv;
  const deployedEnv = {
    NODE_ENV: 'production',
    ADMIN_FORWARDER_SECRET: 'secret',
    PROBLEM_REPORT_LARGE_BODY: '1',
  } as NodeJS.ProcessEnv;

  it('applies to the exact send only: one method, one spelling of the path', () => {
    expect(problemReportJsonLimitApplies(send(), localEnv)).toBe(true);
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'post']) {
      expect(problemReportJsonLimitApplies(send({ method }), localEnv)).toBe(
        false,
      );
    }
    for (const path of [
      `${ADMIN_V2_PROBLEM_REPORTS_PATH}/`,
      `${ADMIN_V2_PROBLEM_REPORTS_PATH}/email`,
      `${ADMIN_V2_PROBLEM_REPORTS_PATH}/availability`,
      ADMIN_V2_PROBLEM_REPORTS_PATH.toUpperCase(),
      '/admin/problem-reports-x',
      '/echo',
    ]) {
      expect(problemReportJsonLimitApplies(send({ path }), localEnv)).toBe(
        false,
      );
    }
  });

  it('on a deployed API, applies only with the admin forwarder secret', () => {
    expect(problemReportJsonLimitApplies(send(), deployedEnv)).toBe(false);
    expect(
      problemReportJsonLimitApplies(
        send({ headers: { 'x-admin-forwarder': 'wrong' } }),
        deployedEnv,
      ),
    ).toBe(false);
    expect(
      problemReportJsonLimitApplies(
        send({ headers: { 'x-admin-forwarder': 'secret' } }),
        deployedEnv,
      ),
    ).toBe(true);
  });

  it('fails closed when a deployed API has no forwarder secret', () => {
    expect(
      problemReportJsonLimitApplies(send(), {
        NODE_ENV: 'production',
      } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      problemReportJsonLimitApplies(send(), {
        NODE_ENV: 'test',
        RAILWAY_SERVICE_NAME: 'gogocash-api',
      } as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it('stays at the default limit unless PROBLEM_REPORT_LARGE_BODY is exactly 1', () => {
    const off = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
    expect(problemReportJsonLimitApplies(send(), off)).toBe(false);
    for (const value of ['', '0', 'true', 'yes', '1 ']) {
      expect(
        problemReportJsonLimitApplies(send(), {
          ...off,
          PROBLEM_REPORT_LARGE_BODY: value,
        }),
      ).toBe(false);
    }
    // The forwarder header does not widen the body while the switch is off.
    expect(
      problemReportJsonLimitApplies(
        send({ headers: { 'x-admin-forwarder': 'secret' } }),
        {
          NODE_ENV: 'production',
          ADMIN_FORWARDER_SECRET: 'secret',
        } as NodeJS.ProcessEnv,
      ),
    ).toBe(false);
    expect(
      problemReportJsonLimitApplies(send(), {
        ...off,
        PROBLEM_REPORT_LARGE_BODY: '1',
        MEMBER_MERGE_ENABLED: '0',
      }),
    ).toBe(true);
  });
});

describe('problem-report parse slots (#5710 E4)', () => {
  it('allows two parses at once, apart from the merge slots', () => {
    expect(PROBLEM_REPORT_MAX_CONCURRENT_PARSES).toBe(2);
    const slots = problemReportParseSlots();
    const merge = memberMergeParseSlots();
    expect(slots.tryAcquire()).toEqual(expect.any(Function));
    expect(slots.tryAcquire()).toEqual(expect.any(Function));
    expect(slots.tryAcquire()).toBeNull();
    // Two screenshots in flight never turn away a merge, nor the other way round.
    expect(merge.tryAcquire()).toEqual(expect.any(Function));
  });

  it('holds a send for longer than its email may take with a screenshot attached', () => {
    // Review of #6098, IR-3: the slot is held until the answer ends, and the
    // answer waits for the email. A limit under the email's budget cuts the
    // admin off while the email may still go out.
    expect(problemReportParseSlots().holdLimitMs).toBe(
      PROBLEM_REPORT_PARSE_SLOT_LIMIT_MS,
    );
    expect(PROBLEM_REPORT_PARSE_SLOT_LIMIT_MS).toBeGreaterThan(
      EMAIL_ATTACHMENT_SEND_BUDGET_MS,
    );
    expect(memberMergeParseSlots().holdLimitMs).toBe(
      MEMBER_MERGE_PARSE_SLOT_LIMIT_MS,
    );
  });
});

describe('member-merge parse slots (#5129)', () => {
  it('allows two parses at once', () => {
    expect(MEMBER_MERGE_MAX_CONCURRENT_PARSES).toBe(2);
    const slots = memberMergeParseSlots();
    const first = slots.tryAcquire();
    const second = slots.tryAcquire();

    expect(first).toEqual(expect.any(Function));
    expect(second).toEqual(expect.any(Function));
    expect(slots.inFlight).toBe(2);
    expect(slots.tryAcquire()).toBeNull();
    expect(slots.inFlight).toBe(2);
  });

  it('frees a slot once, however many times its release runs', () => {
    const slots = memberMergeParseSlots();
    const first = slots.tryAcquire();
    slots.tryAcquire();

    first?.();
    first?.();
    first?.();

    expect(slots.inFlight).toBe(1);
    expect(slots.tryAcquire()).toEqual(expect.any(Function));
    expect(slots.tryAcquire()).toBeNull();
  });
});

/**
 * #4336 slice B1 (#5139 prerequisite 1, review L1 and L2 on #5139): a slot
 * is freed only when both the parse and the response have ended, a body
 * whose client has gone is dropped, and every slot has a time limit. Driven
 * with a stand-in parse and a stand-in response, so each order of events can
 * be forced.
 */
describe('member-merge parse slot lifetime (#4336 slice B1)', () => {
  type FakeRes = EventEmitter & {
    writableFinished: boolean;
    destroyed: boolean;
    setHeader: jest.Mock;
    destroy: jest.Mock;
  };
  const savedSwitch = process.env.MEMBER_MERGE_ENABLED;
  const savedSecret = process.env.ADMIN_FORWARDER_SECRET;

  beforeEach(() => {
    process.env.MEMBER_MERGE_ENABLED = '1';
    delete process.env.ADMIN_FORWARDER_SECRET;
  });
  afterAll(() => {
    if (savedSwitch === undefined) delete process.env.MEMBER_MERGE_ENABLED;
    else process.env.MEMBER_MERGE_ENABLED = savedSwitch;
    if (savedSecret === undefined) delete process.env.ADMIN_FORWARDER_SECRET;
    else process.env.ADMIN_FORWARDER_SECRET = savedSecret;
  });

  /**
   * How `res.destroy()` behaves (#5199 security review S1):
   * - 'sync': emits 'close' at once (a response that has its socket).
   * - 'node26': a pipelined answer queued behind another has no socket yet;
   *   Node 26.1 and later emit 'close' on the next tick.
   * - 'node24': the same on Node 24 and 26.0, which emit nothing at all.
   */
  type DestroyMode = 'sync' | 'node26' | 'node24';

  function fakeRes(mode: DestroyMode = 'sync'): FakeRes {
    const res = Object.assign(new EventEmitter(), {
      writableFinished: false,
      destroyed: false,
      setHeader: jest.fn(),
      destroy: jest.fn(() => {
        res.destroyed = true;
        if (mode === 'sync') res.emit('close');
        else if (mode === 'node26') process.nextTick(() => res.emit('close'));
      }),
    });
    return res;
  }

  /** The response is sent: 'finish', then 'close', as Node orders them. */
  function answer(res: FakeRes): void {
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
  }

  /** A parse that sets the body and then waits until the test lets it end. */
  function deferredParse() {
    let finish: (error?: unknown) => void = () => undefined;
    const parse: RequestHandler = (req, _res, next) => {
      finish = (error?: unknown) => {
        if (!error) req.body = { pictures: ['a large body'] };
        next(error);
      };
    };
    return { parse, end: (error?: unknown) => finish(error) };
  }

  function start(
    holdLimitMs = MEMBER_MERGE_PARSE_SLOT_LIMIT_MS,
    mode: DestroyMode = 'sync',
  ) {
    const slots = memberMergeParseSlots(
      MEMBER_MERGE_MAX_CONCURRENT_PARSES,
      holdLimitMs,
    );
    const parse = deferredParse();
    const socket = { destroy: jest.fn() };
    const req = {
      method: 'POST',
      path: ADMIN_V2_MEMBER_MERGE_PATH,
      headers: {},
      body: undefined,
      socket,
    } as unknown as Request;
    const res = fakeRes(mode);
    const next = jest.fn() as unknown as jest.Mock & NextFunction;
    memberMergeJsonParser(slots, parse.parse)(
      req,
      res as unknown as Response,
      next,
    );
    return { slots, req, res, socket, next, end: parse.end };
  }

  it('has a time limit of 60 s by default', () => {
    expect(MEMBER_MERGE_PARSE_SLOT_LIMIT_MS).toBe(60_000);
    expect(memberMergeParseSlots().holdLimitMs).toBe(60_000);
  });

  it('holds the slot through the handler and frees it when the answer is sent', () => {
    const run = start();
    expect(run.slots.inFlight).toBe(1);
    run.end();
    expect(run.next).toHaveBeenCalledWith(undefined);
    expect(run.req.body).toEqual({ pictures: ['a large body'] });
    expect(run.slots.inFlight).toBe(1);
    answer(run.res);
    expect(run.slots.inFlight).toBe(0);
  });

  it('a client that leaves during the parse keeps the slot until the parse ends, then the body is dropped and nothing runs', () => {
    const run = start();
    run.res.emit('close');
    expect(run.slots.inFlight).toBe(1);
    run.end();
    expect(run.slots.inFlight).toBe(0);
    expect(run.req.body).toBeUndefined();
    expect(run.next).not.toHaveBeenCalled();
  });

  it('a client that leaves after the parse frees the slot and drops the parsed body', () => {
    const run = start();
    run.end();
    expect(run.req.body).toBeDefined();
    run.res.emit('close');
    expect(run.slots.inFlight).toBe(0);
    expect(run.req.body).toBeUndefined();
  });

  it('a parse refusal (413, 400, 415) goes on to the filter and frees the slot once answered', () => {
    const run = start();
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
    });
    run.end(tooLarge);
    expect(run.next).toHaveBeenCalledWith(tooLarge);
    expect(run.slots.inFlight).toBe(1);
    answer(run.res);
    expect(run.slots.inFlight).toBe(0);
  });

  it('frees a slot held past its time limit, drops the body and closes the connection', async () => {
    const run = start(20);
    run.end();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(run.slots.inFlight).toBe(0);
    expect(run.res.destroy).toHaveBeenCalledTimes(1);
    expect(run.req.body).toBeUndefined();
    // A later answer or close does not free a second slot.
    const other = run.slots.tryAcquire();
    expect(other).toEqual(expect.any(Function));
    answer(run.res);
    expect(run.slots.inFlight).toBe(1);
  });

  it('a slot freed in time stops its timer', async () => {
    const run = start(20);
    run.end();
    answer(run.res);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(run.res.destroy).not.toHaveBeenCalled();
    expect(run.socket.destroy).not.toHaveBeenCalled();
  });

  // #5199 review round 2, F4 (T1): a write whose body was parsed in time but
  // whose guards are still running at the limit loses its body there. With a
  // `destroy()` that emits no 'close' (Node 24, 26.0; a queued pipelined
  // answer), only the timer itself can drop it.
  it('drops a parsed body still waiting on its guards at the time limit, even when destroy emits nothing', async () => {
    const run = start(20, 'node24');
    run.end();
    expect(run.next).toHaveBeenCalledWith(undefined);
    expect(run.req.body).toEqual({ pictures: ['a large body'] });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(run.req.body).toBeUndefined();
    expect(run.slots.inFlight).toBe(0);
    expect(run.socket.destroy).toHaveBeenCalledTimes(1);
  });

  // #5199 security review S2: the limit runs from the gate, so a client that
  // is still sending its body cannot hold a slot past it.
  it('frees a slot whose body is still arriving at the time limit: slot 0, connection closed, nothing runs', async () => {
    const run = start(20);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(run.slots.inFlight).toBe(0);
    expect(run.socket.destroy).toHaveBeenCalledTimes(1);
    expect(run.res.destroy).toHaveBeenCalledTimes(1);
    expect(run.next).not.toHaveBeenCalled();
  });

  // #5199 security review S1: a pipelined write whose answer is queued
  // behind another has no socket on `res`. Node 24 and 26.0 emit no 'close'
  // for its `res.destroy()`; 26.1 and later emit it on the next tick. Under
  // both, a body that finishes after the limit is dropped and runs nothing,
  // and the connection itself is closed at the limit.
  it.each<DestroyMode>(['node24', 'node26'])(
    'a body that finishes after the time limit is dropped and runs nothing (%s destroy)',
    async (mode) => {
      const run = start(20, mode);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(run.slots.inFlight).toBe(0);
      expect(run.socket.destroy).toHaveBeenCalledTimes(1);

      // The rest of the body arrives after the limit.
      run.end();

      expect(run.next).not.toHaveBeenCalled();
      expect(run.req.body).toBeUndefined();
      expect(run.slots.inFlight).toBe(0);
      // Its late end frees nothing else: another write still gets a slot,
      // and the cap of two still holds.
      expect(run.slots.tryAcquire()).toEqual(expect.any(Function));
      expect(run.slots.tryAcquire()).toEqual(expect.any(Function));
      expect(run.slots.tryAcquire()).toBeNull();
    },
  );
});

describe('registerApiBodyParsers', () => {
  it('preserves the exact JSON bytes when registered before Nest init', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerApiBodyParsers(registrarFor(expressApp, adapter));
    // Mirrors NestApplication.init(). A correct custom parser has the same
    // middleware name, so the adapter does not install a second consumer.
    adapter.registerParserMiddleware('', true);
    expressApp.post('/signed-json', (req, res) => {
      const rawBody = (req as typeof req & { rawBody?: Buffer }).rawBody;
      res.json({
        parsed: req.body,
        rawBody: Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : null,
      });
    });

    const raw = '{"event":{"id":"event-1"},"spacing":true}';
    await request(expressApp)
      .post('/signed-json')
      .set('content-type', 'application/json')
      .send(raw)
      .expect(200)
      .expect({
        parsed: { event: { id: 'event-1' }, spacing: true },
        rawBody: raw,
      });
  });

  it('refuses compressed request bodies instead of inflating them (CVE-2026-111181)', async () => {
    // body-parser 2.3.0 can be crashed by a malformed gzip stream. No client
    // or provider sends compressed request bodies, so the API never inflates.
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerApiBodyParsers(registrarFor(expressApp, adapter));
    expressApp.post('/json', (_req, res) => res.sendStatus(204));

    await request(expressApp)
      .post('/json')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send(gzipSync(JSON.stringify({ value: 1 })))
      .expect(415);
  });

  it('retains the API 256kb JSON limit', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerApiBodyParsers(registrarFor(expressApp, adapter));
    expressApp.post('/json', (_req, res) => res.sendStatus(204));

    await request(expressApp)
      .post('/json')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ value: 'x'.repeat(257 * 1024) }))
      .expect(413);
  });
});
