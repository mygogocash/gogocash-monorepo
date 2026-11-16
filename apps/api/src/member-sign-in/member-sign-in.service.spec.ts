import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';
import {
  MemberSignInService,
  isMemberSignInLogEnabled,
} from './member-sign-in.service';

type Doc = Record<string, unknown>;

const MEMBER = new Types.ObjectId('665f0c0ffee0000000000001');
const OTHER = new Types.ObjectId('665f0c0ffee0000000000002');
const NOW = new Date('2026-10-28T02:15:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const AGENT = 'GoGoCash/1.0.12 CFNetwork/1568.200.51 Darwin/24.1.0';

/** The operators the reads may use; anything else fails the test. */
function matchesValue(value: unknown, cond: unknown): boolean {
  if (cond instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(cond);
  }
  if (cond === null || typeof cond !== 'object') return value === cond;
  const ops = cond as Doc;
  return Object.entries(ops).every(([op, arg]) => {
    switch (op) {
      case '$gte':
        return value instanceof Date && value >= (arg as Date);
      case '$lt':
        return value instanceof Date && value < (arg as Date);
      case '$regex':
        return (
          typeof value === 'string' &&
          new RegExp(arg as string, (ops.$options as string) ?? '').test(value)
        );
      case '$options':
        return true;
      default:
        throw new Error(`operator not allowed: ${op}`);
    }
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key.startsWith('$')) throw new Error(`top-level ${key}`);
    return matchesValue(doc[key], cond);
  });
}

function sortValue(doc: Doc, key: string): number | string {
  const value = doc[key];
  return value instanceof Date ? value.getTime() : String(value);
}

/** Just enough of the Mongoose model; it evaluates the filters it is given. */
class FakeSignInModel {
  readonly selects: string[] = [];
  readonly create = jest.fn(async (doc: Doc) => {
    this.docs.push({ _id: new Types.ObjectId(), ...doc });
    return doc;
  });
  readonly deleteMany = jest.fn(async (filter: Doc) => {
    const before = this.docs.length;
    this.docs = this.docs.filter((doc) => !matches(doc, filter));
    return { deletedCount: before - this.docs.length };
  });

  constructor(public docs: Doc[] = []) {}

  find(filter: Doc) {
    let fields: string[] = [];
    let sort: [string, number][] = [];
    let skip = 0;
    let limit = Number.POSITIVE_INFINITY;
    const query = {
      select: (value: string) => {
        this.selects.push(value);
        fields = value.split(/\s+/);
        return query;
      },
      sort: (value: Record<string, 1 | -1>) => {
        sort = Object.entries(value);
        return query;
      },
      skip: (value: number) => {
        skip = value;
        return query;
      },
      limit: (value: number) => {
        limit = value;
        return query;
      },
      lean: () => query,
      exec: async () =>
        this.docs
          .filter((doc) => matches(doc, filter))
          .sort((a, b) => {
            for (const [key, dir] of sort) {
              const av = sortValue(a, key);
              const bv = sortValue(b, key);
              if (av < bv) return -dir;
              if (av > bv) return dir;
            }
            return 0;
          })
          .slice(skip, skip + limit)
          .map((doc) =>
            Object.fromEntries(
              Object.entries(doc).filter(
                ([key]) => key === '_id' || fields.includes(key),
              ),
            ),
          ),
    };
    return query;
  }

  countDocuments(filter: Doc) {
    return {
      exec: async () => this.docs.filter((doc) => matches(doc, filter)).length,
    };
  }
}

function serviceWith(docs: Doc[] = []) {
  const model = new FakeSignInModel(docs);
  return {
    model,
    service: new MemberSignInService(
      new MongoMemberSignInAdapter(model as never),
    ),
  };
}

/** A stored row, as the writer leaves it. */
function stored(at: string, extra: Doc = {}): Doc {
  return {
    _id: new Types.ObjectId(),
    user_id: MEMBER,
    at: new Date(at),
    action: 'sign_in',
    auth_method: 'line',
    ip: '203.0.113.24',
    ip_trusted: true,
    platform: 'ios',
    app_version: '1.0.12',
    user_agent: AGENT,
    expires_at: new Date(Date.parse(at) + 90 * DAY_MS),
    ...extra,
  };
}

const signedIn = (extra: Doc = {}) => ({
  token: 'jwt',
  user: { _id: MEMBER, provider: 'line' },
  is_new_user: false,
  auth_flow: 'login',
  ...extra,
});

/** A request that came through our Cloudflare edge, from build ios/1.0.12. */
const throughEdge = (ip = '203.0.113.24', extra: Doc = {}) => ({
  headers: {
    'x-edge-auth': 'edge-secret',
    'cf-connecting-ip': ip,
    'x-gogocash-client': 'ios/1.0.12',
    'user-agent': AGENT,
    ...extra,
  },
});

describe('MemberSignInService (#3478)', () => {
  const ORIGINAL = {
    log: process.env.MEMBER_SIGN_IN_LOG_ENABLED,
    secret: process.env.CF_EDGE_SECRET,
    header: process.env.CF_EDGE_HEADER,
  };

  beforeEach(() => {
    process.env.MEMBER_SIGN_IN_LOG_ENABLED = '1';
    process.env.CF_EDGE_SECRET = 'edge-secret';
    delete process.env.CF_EDGE_HEADER;
  });

  afterEach(() => {
    for (const [key, value] of [
      ['MEMBER_SIGN_IN_LOG_ENABLED', ORIGINAL.log],
      ['CF_EDGE_SECRET', ORIGINAL.secret],
      ['CF_EDGE_HEADER', ORIGINAL.header],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  describe('record', () => {
    it('given the switch is unset or not the literal 1 > then nothing is written', async () => {
      const { service, model } = serviceWith();

      for (const value of [undefined, '0', 'true', ' 1', '1 ']) {
        if (value === undefined) delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
        else process.env.MEMBER_SIGN_IN_LOG_ENABLED = value;
        expect(isMemberSignInLogEnabled()).toBe(false);
        await service.record(throughEdge(), signedIn(), 'line', NOW);
      }

      expect(model.create).not.toHaveBeenCalled();
    });

    it('given a sign-in through the edge > then one row with the time, action, method, trusted IP, app build, User-Agent and a 90-day expiry', async () => {
      const { service, model } = serviceWith();

      await service.record(throughEdge(), signedIn(), 'line', NOW);

      expect(model.create).toHaveBeenCalledTimes(1);
      expect(model.create).toHaveBeenCalledWith({
        user_id: MEMBER,
        at: NOW,
        action: 'sign_in',
        auth_method: 'line',
        ip: '203.0.113.24',
        ip_trusted: true,
        platform: 'ios',
        app_version: '1.0.12',
        user_agent: AGENT,
        expires_at: new Date('2027-01-26T02:15:00.000Z'),
      });
    });

    it('given a User-Agent over 256 characters, or none > then its first 256 characters are kept, or null', async () => {
      const { service, model } = serviceWith();
      const long = `${'a'.repeat(250)} ${'b'.repeat(50)}`;

      await service.record(
        throughEdge('203.0.113.24', { 'user-agent': ` ${long} ` }),
        signedIn(),
        'line',
        NOW,
      );
      await service.record(
        { headers: { 'cf-connecting-ip': '203.0.113.24' } },
        signedIn(),
        'line',
        NOW,
      );

      expect(model.create.mock.calls.map(([row]) => row.user_agent)).toEqual([
        long.slice(0, 256),
        null,
      ]);
    });

    it('given a registration > then the row says register, whether the outcome says so by auth_flow or by is_new_user', async () => {
      const { service, model } = serviceWith();

      await service.record(
        throughEdge(),
        signedIn({ is_new_user: true, auth_flow: 'register' }),
        'firebase',
        NOW,
      );
      await service.record(
        throughEdge(),
        signedIn({ is_new_user: true, auth_flow: undefined }),
        'minipay',
        NOW,
      );

      expect(model.create.mock.calls.map(([row]) => row.action)).toEqual([
        'register',
        'register',
      ]);
    });

    it('given the edge secret is set but the request did not bring it > then the IP is stored unverified', async () => {
      const { service, model } = serviceWith();

      await service.record(
        { headers: { 'cf-connecting-ip': '198.51.100.7' } },
        signedIn(),
        'telegram',
        NOW,
      );
      await service.record(
        throughEdge('198.51.100.8', { 'x-edge-auth': 'wrong-secret' }),
        signedIn(),
        'telegram',
        NOW,
      );

      expect(
        model.create.mock.calls.map(([row]) => [row.ip, row.ip_trusted]),
      ).toEqual([
        ['198.51.100.7', false],
        ['198.51.100.8', false],
      ]);
    });

    it('given CF_EDGE_SECRET is not set > then every IP is stored unverified', async () => {
      delete process.env.CF_EDGE_SECRET;
      const { service, model } = serviceWith();

      await service.record(throughEdge(), signedIn(), 'telegram_miniapp', NOW);

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ ip: '203.0.113.24', ip_trusted: false }),
      );
    });

    it('given the edge vouches for the request but its IP came from x-forwarded-for, not cf-connecting-ip > then the IP is stored unverified', async () => {
      const { service, model } = serviceWith();

      await service.record(
        {
          headers: {
            'x-edge-auth': 'edge-secret',
            'x-forwarded-for': '198.51.100.7, 10.0.0.1',
          },
        },
        signedIn(),
        'line',
        NOW,
      );

      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({ ip: '198.51.100.7', ip_trusted: false }),
      );
    });

    it('given a client IP that is not an IP address > then no IP text is kept and the row is unverified, even through the edge', async () => {
      const { service, model } = serviceWith();

      for (const forged of [
        '<script>alert(1)</script>',
        'fe80::1%en0',
        '203.0.113',
        '1'.repeat(46),
      ]) {
        await service.record(throughEdge(forged), signedIn(), 'line', NOW);
      }

      expect(
        model.create.mock.calls.map(([row]) => [row.ip, row.ip_trusted]),
      ).toEqual([
        ['', false],
        ['', false],
        ['', false],
        ['', false],
      ]);
    });

    it('given an upper-case IPv6 address or an IPv4 address seen as IPv6 > then it is stored in lower case, the IPv4 one as plain IPv4', async () => {
      const { service, model } = serviceWith();

      await service.record(throughEdge('2001:DB8::1'), signedIn(), 'line', NOW);
      await service.record(
        throughEdge('::FFFF:203.0.113.5'),
        signedIn(),
        'line',
        NOW,
      );

      expect(model.create.mock.calls.map(([row]) => row.ip)).toEqual([
        '2001:db8::1',
        '203.0.113.5',
      ]);
    });

    it('given no X-GoGoCash-Client header, or one that does not parse > then platform and app version are null', async () => {
      const { service, model } = serviceWith();

      await service.record(
        { headers: { 'x-edge-auth': 'edge-secret' } },
        signedIn(),
        'line',
        NOW,
      );
      await service.record(
        throughEdge('203.0.113.24', { 'x-gogocash-client': 'ios/1.0.12 beta' }),
        signedIn(),
        'line',
        NOW,
      );

      expect(
        model.create.mock.calls.map(([row]) => [row.platform, row.app_version]),
      ).toEqual([
        [null, null],
        [null, null],
      ]);
    });

    it('given an outcome that names no member > then nothing is written', async () => {
      const { service, model } = serviceWith();

      for (const outcome of [
        undefined,
        {},
        { user: null },
        { user: { _id: 'user-1' } },
      ]) {
        await service.record(throughEdge(), outcome, 'line', NOW);
      }

      expect(model.create).not.toHaveBeenCalled();
    });

    it('given the write fails > then record resolves, and the warning names the error but never the IP or the member', async () => {
      const { service, model } = serviceWith();
      const failure = Object.assign(
        new Error(`E11000 ${MEMBER.toHexString()} 203.0.113.24`),
        { name: 'MongoServerError' },
      );
      model.create.mockRejectedValueOnce(failure);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.record(throughEdge(), signedIn(), 'line', NOW),
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'Member sign-in log write failed: MongoServerError',
      );
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain('203.0.113.24');
      expect(logged).not.toContain(MEMBER.toHexString());
    });
  });

  describe('pageForMember', () => {
    it('given no member > then an empty page with the page asked for, and no read', async () => {
      const { service, model } = serviceWith([stored('2026-10-28T02:15:00Z')]);

      await expect(
        service.pageForMember(null, { page: 2, limit: 10 }),
      ).resolves.toEqual({
        data: [],
        meta: { total: 0, page: 2, limit: 10, totalPages: 0 },
      });
      expect(model.selects).toEqual([]);
    });

    it('given rows of two members > then only this member, newest first, in the contract shape and nothing more', async () => {
      const { service, model } = serviceWith([
        stored('2026-09-02T04:30:00Z', {
          action: 'register',
          auth_method: 'firebase',
          ip: '2001:db8::1',
          ip_trusted: false,
          platform: null,
          app_version: null,
        }),
        stored('2026-10-28T02:15:00Z'),
        stored('2026-10-30T00:00:00Z', { user_id: OTHER, ip: '192.0.2.1' }),
      ]);

      const page = await service.pageForMember(MEMBER, {});

      expect(page).toEqual({
        data: [
          {
            at: '2026-10-28T02:15:00.000Z',
            action: 'sign_in',
            authMethod: 'line',
            ip: '203.0.113.24',
            ipTrusted: true,
            platform: 'ios',
            appVersion: '1.0.12',
          },
          {
            at: '2026-09-02T04:30:00.000Z',
            action: 'register',
            authMethod: 'firebase',
            ip: '2001:db8::1',
            ipTrusted: false,
            platform: null,
            appVersion: null,
          },
        ],
        meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
      });
      // Never the member id, the expiry or the User-Agent, even into memory.
      expect(model.selects).toEqual([
        'at action auth_method ip ip_trusted platform app_version',
      ]);
    });

    it('given two rows at the same time > then the newer row id comes first', async () => {
      const older = stored('2026-10-28T02:15:00Z', {
        _id: new Types.ObjectId('665f0c0ffee00000000000a1'),
        ip: '192.0.2.1',
      });
      const newer = stored('2026-10-28T02:15:00Z', {
        _id: new Types.ObjectId('665f0c0ffee00000000000a2'),
        ip: '192.0.2.2',
      });
      const { service } = serviceWith([older, newer]);

      const page = await service.pageForMember(MEMBER, {});

      expect(page.data.map((row) => row.ip)).toEqual([
        '192.0.2.2',
        '192.0.2.1',
      ]);
    });

    it('given a range > then rows from its start, included, to its end, excluded', async () => {
      const { service } = serviceWith([
        stored('2026-10-27T16:59:59.999Z', { ip: '192.0.2.1' }),
        stored('2026-10-27T17:00:00.000Z', { ip: '192.0.2.2' }),
        stored('2026-10-28T16:59:59.999Z', { ip: '192.0.2.3' }),
        stored('2026-10-28T17:00:00.000Z', { ip: '192.0.2.4' }),
      ]);

      const page = await service.pageForMember(MEMBER, {
        start: new Date('2026-10-27T17:00:00.000Z'),
        endExclusive: new Date('2026-10-28T17:00:00.000Z'),
      });

      expect(page.data.map((row) => row.ip)).toEqual([
        '192.0.2.3',
        '192.0.2.2',
      ]);
      expect(page.meta.total).toBe(2);
    });

    it('given an IP filter > then the IPs equal to it or starting with it, compared without case, with a dot read as a dot', async () => {
      const { service } = serviceWith([
        stored('2026-10-28T05:00:00Z', { ip: '203.0.113.24' }),
        stored('2026-10-28T04:00:00Z', { ip: '203.0.113.99' }),
        stored('2026-10-28T03:00:00Z', { ip: '2001:db8:abc::1' }),
        stored('2026-10-28T02:00:00Z', { ip: '10.1.2.3' }),
        stored('2026-10-28T01:00:00Z', { ip: '1001:db8::1' }),
      ]);
      const ips = async (ip: string) =>
        (await service.pageForMember(MEMBER, { ip })).data.map((row) => row.ip);

      expect(await ips('203.0.113.')).toEqual(['203.0.113.24', '203.0.113.99']);
      expect(await ips('203.0.113.24')).toEqual(['203.0.113.24']);
      expect(await ips('2001:DB8:ABC')).toEqual(['2001:db8:abc::1']);
      expect(await ips('10.1')).toEqual(['10.1.2.3']);
      expect(await ips('113.24')).toEqual([]);
    });

    it('given an IP filter written as an IPv4 address seen as IPv6, in any case > then it finds the row stored as plain IPv4', async () => {
      const { service } = serviceWith([
        stored('2026-10-28T05:00:00Z', { ip: '203.0.113.5' }),
        stored('2026-10-28T04:00:00Z', { ip: '2001:db8::1' }),
      ]);
      const ips = async (ip: string) =>
        (await service.pageForMember(MEMBER, { ip })).data.map((row) => row.ip);

      expect(await ips('::FFFF:203.0.113.5')).toEqual(['203.0.113.5']);
      expect(await ips('::ffff:203.0.113.')).toEqual(['203.0.113.5']);
      // Only an IPv4 address after it is unwrapped: the prefix alone is kept.
      expect(await ips('::ffff:')).toEqual([]);
    });

    it('given a page and a page size > then that slice, with the total and the page count', async () => {
      const { service } = serviceWith(
        [1, 2, 3, 4, 5].map((day) =>
          stored(`2026-10-0${day}T00:00:00Z`, { ip: `192.0.2.${day}` }),
        ),
      );

      const page = await service.pageForMember(MEMBER, { page: 2, limit: 2 });

      expect(page.data.map((row) => row.ip)).toEqual([
        '192.0.2.3',
        '192.0.2.2',
      ]);
      expect(page.meta).toEqual({ total: 5, page: 2, limit: 2, totalPages: 3 });
    });

    it('given no page or page size, or ones past the bounds > then page 1 of 20, at most page 1000 of 100', async () => {
      const { service } = serviceWith();

      const meta = async (page?: number, limit?: number) =>
        (await service.pageForMember(MEMBER, { page, limit })).meta;

      expect(await meta()).toEqual({
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      });
      expect(await meta(5000, 500)).toEqual({
        total: 0,
        page: 1000,
        limit: 100,
        totalPages: 0,
      });
    });
  });

  describe('gatherForUser', () => {
    it('given rows > then every row of the member, oldest first, with its User-Agent and no ids or expiry', async () => {
      const { service } = serviceWith([
        stored('2026-10-28T02:15:00Z'),
        stored('2026-09-02T04:30:00Z', { action: 'register' }),
        stored('2026-10-30T00:00:00Z', { user_id: OTHER }),
      ]);

      await expect(
        service.gatherForUser(MEMBER.toHexString()),
      ).resolves.toEqual({
        signIns: [
          {
            at: '2026-09-02T04:30:00.000Z',
            action: 'register',
            authMethod: 'line',
            ip: '203.0.113.24',
            ipTrusted: true,
            platform: 'ios',
            appVersion: '1.0.12',
            userAgent: AGENT,
          },
          {
            at: '2026-10-28T02:15:00.000Z',
            action: 'sign_in',
            authMethod: 'line',
            ip: '203.0.113.24',
            ipTrusted: true,
            platform: 'ios',
            appVersion: '1.0.12',
            userAgent: AGENT,
          },
        ],
      });
    });

    it('given an id that is not an ObjectId > then an empty section and no read', async () => {
      const { service, model } = serviceWith([stored('2026-10-28T02:15:00Z')]);

      await expect(service.gatherForUser('not-an-id')).resolves.toEqual({
        signIns: [],
      });
      expect(model.selects).toEqual([]);
    });
  });

  describe('purgeForUser', () => {
    it("given the member's rows > then deletes all of them and only them, and counts them", async () => {
      const { service, model } = serviceWith([
        stored('2026-10-28T02:15:00Z'),
        stored('2026-09-02T04:30:00Z'),
        stored('2026-10-30T00:00:00Z', { user_id: OTHER }),
      ]);

      await expect(service.purgeForUser(MEMBER)).resolves.toEqual({
        signIns: 2,
      });
      expect(model.docs.map((doc) => String(doc.user_id))).toEqual([
        OTHER.toHexString(),
      ]);
    });

    it('given the store fails > then the error reaches the caller, so erasure retries the account', async () => {
      const { service, model } = serviceWith();
      model.deleteMany.mockRejectedValueOnce(new Error('mongo unreachable'));

      await expect(service.purgeForUser(MEMBER)).rejects.toThrow(
        'mongo unreachable',
      );
    });
  });
});
