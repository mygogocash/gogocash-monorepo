import type { ExecutionContext, INestApplication, Type } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { OptionalFirebaseAuthGuard } from '../src/auth/optional-firebase-auth.guard';
import { SanitisedExceptionFilter } from '../src/common/sanitised-exception.filter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../src/test-support/local-mongo-uri';

/**
 * #6834 step 2: the GoGoSpend routes are removed, on the real AppModule.
 *
 * - Each of the 14 routes the module answered now gets the router's 404: the
 *   same answer as a path that was never mounted, with or without a member.
 * - GET /product-access/me still answers both `spend` and `compare`: an app
 *   that misses either key treats both as denied, so dropping `spend` would
 *   hide GoGoCompare on installed builds. Compare still admits a member on its
 *   allowlist, and `spend` stays false while Spend access is off.
 *
 * Runs only when QA_LOCAL_MONGO_URI is a loopback mongodb:// URI (`npm run
 * test:mongo`), and is skipped otherwise (CI has no MongoDB). The app connects
 * to this run's own database on that server, checked before the first write
 * and dropped at the end. The Firebase check is replaced by a stand-in that
 * reads the member id from a test header; the global error filter is the one
 * main.ts installs.
 */
const LOCAL_MONGO_URI = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = LOCAL_MONGO_URI ? describe : describe.skip;

type Method = 'get' | 'post' | 'patch' | 'delete';

const SOME_ID = '507f1f77bcf86cd799439011';

/** Every route the GoGoSpend module answered (13 for members, 1 public). */
const FORMER_SPEND_ROUTES: ReadonlyArray<readonly [Method, string]> = [
  ['get', '/spend/summary'],
  ['get', '/spend/months'],
  ['get', '/spend/txs'],
  ['post', '/spend/txs'],
  ['patch', `/spend/txs/${SOME_ID}`],
  ['delete', `/spend/txs/${SOME_ID}`],
  ['post', '/spend/imports'],
  ['post', '/spend/slips/read'],
  ['get', '/spend/bank-link'],
  ['post', '/spend/bank-link/connect'],
  ['get', `/spend/imports/${SOME_ID}`],
  ['get', '/spend/categories'],
  ['post', '/spend/categories'],
  // The Salt Edge callback: public, no login, no product gate.
  ['post', '/spend/bank-link/callbacks'],
];

/** A path no controller ever mounted: the router's own answer. */
const NEVER_MOUNTED = '/e2e-route-never-mounted';

const MEMBER_HEADER = 'x-e2e-member';

suite('GoGoSpend routes removed (#6834 step 2): the real AppModule', () => {
  jest.setTimeout(180_000);

  // This run's own database on the local server, never the one the URI names.
  const database = `gogospend_removed_${process.pid}_${Date.now()}`;
  const previousMongoUri = process.env.MONGO_URI;
  const allowed = new Types.ObjectId();
  const notListed = new Types.ObjectId();
  let app: INestApplication | undefined;
  let connection: Connection | undefined;

  beforeAll(async () => {
    // AppModule reads MONGO_URI when it loads, so it is loaded only after the
    // variable names this run's database.
    process.env.MONGO_URI = localMongoDatabaseUri(LOCAL_MONGO_URI!, database);
    const { AppModule } = require('../src/app.module') as { AppModule: Type };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideGuard(OptionalFirebaseAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest<{
            headers: Record<string, string | undefined>;
            user?: { sub: string };
          }>();
          const member = req.headers[MEMBER_HEADER];
          if (member) req.user = { sub: member };
          return true;
        },
      })
      .compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    // AppModule connects lazily (it must not hold the boot on the first
    // handshake), so wait for the connection before reading its database.
    await connection.asPromise();
    // Fail closed before the first write: only ever this run's own database.
    if (connection.db?.databaseName !== database) {
      throw new Error(
        `gogospend-removed e2e: connected to "${connection.db?.databaseName}", not this run's database "${database}"; refusing to write`,
      );
    }
    // Compare on its allowlist with one member on it. Written before the app
    // starts, so the boot seed (insert only when missing) leaves it alone.
    // Spend access is not written: a missing row is Off.
    await connection
      .collection('product_access')
      .updateOne(
        { product: 'compare' },
        { $set: { product: 'compare', mode: 'allowlist', updated_by: 'e2e' } },
        { upsert: true },
      );
    await connection.collection('product_access_grants').insertOne({
      product: 'compare',
      user_id: allowed,
      granted_by: 'e2e',
    });

    app = moduleRef.createNestApplication();
    // As main.ts does: every error answer goes through this filter.
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    // Drop this run's database, and only that one.
    if (connection?.db?.databaseName === database) {
      await connection.dropDatabase();
    }
    await app?.close();
    if (previousMongoUri === undefined) delete process.env.MONGO_URI;
    else process.env.MONGO_URI = previousMongoUri;
  });

  function send(method: Method, path: string, member?: string) {
    const server = app!.getHttpServer();
    let req = request(server)[method](path);
    if (member) req = req.set(MEMBER_HEADER, member);
    return method === 'post' || method === 'patch' ? req.send({}) : req;
  }

  /** The answer with the path and the clock taken out. */
  function shape(body: Record<string, unknown>, path: string): unknown {
    const rest = { ...body };
    delete rest.timestamp;
    return JSON.parse(JSON.stringify(rest).split(path).join('<path>'));
  }

  it.each(FORMER_SPEND_ROUTES)(
    '%s %s > answers the router 404, like a path that was never mounted',
    async (method, path) => {
      const control = await send(method, NEVER_MOUNTED);
      expect(control.status).toBe(404);

      for (const member of [undefined, allowed.toHexString()]) {
        const res = await send(method, path, member);
        expect(res.status).toBe(404);
        // Nest's router names the method and path it found no handler for.
        expect(res.body.message).toBe(`Cannot ${method.toUpperCase()} ${path}`);
        expect(shape(res.body, path)).toEqual(
          shape(control.body, NEVER_MOUNTED),
        );
      }
    },
  );

  it('GET /product-access/me > a guest gets both keys, each false', async () => {
    const res = await send('get', '/product-access/me');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ spend: false, compare: false });
  });

  it('GET /product-access/me > a member on the Compare allowlist gets compare true, and spend false', async () => {
    const res = await send('get', '/product-access/me', allowed.toHexString());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ spend: false, compare: true });
  });

  it('GET /product-access/me > a member not on the allowlist gets both keys, each false', async () => {
    const res = await send(
      'get',
      '/product-access/me',
      notListed.toHexString(),
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ spend: false, compare: false });
  });
});
