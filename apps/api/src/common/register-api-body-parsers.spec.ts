import { gzipSync } from 'node:zlib';
import express from 'express';
import { ExpressAdapter } from '@nestjs/platform-express';
import {
  ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
  ADMIN_V2_MEMBER_MERGE_PATH,
  ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_SWITCH,
} from '@gogocash/contracts';
import request from 'supertest';
import {
  MEMBER_MERGE_JSON_LIMIT_BYTES,
  MEMBER_MERGE_MAX_CONCURRENT_PARSES,
  memberMergeJsonLimitApplies,
  memberMergeParseSlots,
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
