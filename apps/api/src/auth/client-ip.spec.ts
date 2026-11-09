import { timingSafeEqual } from 'crypto';

import { resolveClientIp } from './client-ip';
import { rateLimitClientKey } from './rate-limit.guard';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return { ...actual, timingSafeEqual: jest.fn(actual.timingSafeEqual) };
});

/**
 * #3478: the one client-IP rule, shared by the rate limiter
 * (rateLimitClientKey) and the member sign-in log. The IP headers are
 * trusted only when the request carries the Cloudflare edge secret.
 */
describe('resolveClientIp (#3478)', () => {
  const ORIGINAL = {
    secret: process.env.CF_EDGE_SECRET,
    header: process.env.CF_EDGE_HEADER,
  };

  afterEach(() => {
    if (ORIGINAL.secret === undefined) delete process.env.CF_EDGE_SECRET;
    else process.env.CF_EDGE_SECRET = ORIGINAL.secret;
    if (ORIGINAL.header === undefined) delete process.env.CF_EDGE_HEADER;
    else process.env.CF_EDGE_HEADER = ORIGINAL.header;
  });

  it('given the edge secret is set and the request presents it > then the cf-connecting-ip value is trusted', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    delete process.env.CF_EDGE_HEADER;

    expect(
      resolveClientIp({
        headers: {
          'x-edge-auth': 'edge-secret',
          'cf-connecting-ip': ' 203.0.113.24 ',
          'x-forwarded-for': '198.51.100.7, 10.0.0.1',
        },
        ip: '10.0.0.2',
      }),
    ).toEqual({
      ip: '203.0.113.24',
      edgeSecretSet: true,
      trusted: true,
      fromCfConnectingIp: true,
    });
  });

  it('given the edge secret is set and the request has no edge header > then the IP is kept but not trusted', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';

    expect(
      resolveClientIp({ headers: { 'cf-connecting-ip': '203.0.113.24' } }),
    ).toEqual({
      ip: '203.0.113.24',
      edgeSecretSet: true,
      trusted: false,
      fromCfConnectingIp: true,
    });
  });

  it('given a wrong edge secret, of the same length or another length > then the IP is not trusted', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';

    for (const presented of ['nope', 'edge-secreT', 'edge-secret-2', ' ']) {
      expect(
        resolveClientIp({
          headers: {
            'x-edge-auth': presented,
            'cf-connecting-ip': '203.0.113.24',
          },
        }),
      ).toEqual({
        ip: '203.0.113.24',
        edgeSecretSet: true,
        trusted: false,
        fromCfConnectingIp: true,
      });
    }
  });

  // #5862 W-2: the edge secret's length is not told by a length check; one
  // compare of two SHA-256 digests decides every presented value.
  it.each([
    ['the exact secret', 'edge-secret', true],
    ['a shorter value', 'nope', false],
    ['a longer value', 'edge-secret-2', false],
    ['a value of the same length', 'edge-secreT', false],
  ])(
    'given %s > one timingSafeEqual over two 32-byte digests decides trust',
    (_label, presented, trusted) => {
      process.env.CF_EDGE_SECRET = 'edge-secret';
      jest.mocked(timingSafeEqual).mockClear();

      expect(
        resolveClientIp({
          headers: {
            'x-edge-auth': presented,
            'cf-connecting-ip': '203.0.113.24',
          },
        }).trusted,
      ).toBe(trusted);

      const calls = jest.mocked(timingSafeEqual).mock.calls;
      expect(calls).toHaveLength(1);
      const [left, right] = calls[0];
      expect(Buffer.isBuffer(left)).toBe(true);
      expect(Buffer.isBuffer(right)).toBe(true);
      expect(left).toHaveLength(32);
      expect(right).toHaveLength(32);
    },
  );

  it('given the edge secret is not set > then nothing is trusted, whatever the request sends', () => {
    delete process.env.CF_EDGE_SECRET;

    expect(
      resolveClientIp({
        headers: {
          'x-edge-auth': 'edge-secret',
          'cf-connecting-ip': '203.0.113.24',
        },
      }),
    ).toEqual({
      ip: '203.0.113.24',
      edgeSecretSet: false,
      trusted: false,
      fromCfConnectingIp: true,
    });
  });

  it('given CF_EDGE_HEADER names another header > then only that header proves the edge', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    process.env.CF_EDGE_HEADER = 'x-gogocash-edge';
    const headers = { 'cf-connecting-ip': '203.0.113.24' };

    expect(
      resolveClientIp({
        headers: { ...headers, 'x-gogocash-edge': 'edge-secret' },
      }).trusted,
    ).toBe(true);
    expect(
      resolveClientIp({ headers: { ...headers, 'x-edge-auth': 'edge-secret' } })
        .trusted,
    ).toBe(false);
  });

  it('given no cf-connecting-ip > then the first x-forwarded-for hop, then the request IP, then the socket peer', () => {
    delete process.env.CF_EDGE_SECRET;

    expect(
      resolveClientIp({
        headers: { 'x-forwarded-for': ' 198.51.100.7 , 10.0.0.1' },
      }).ip,
    ).toBe('198.51.100.7');
    expect(resolveClientIp({ headers: {}, ip: '::ffff:192.0.2.1' }).ip).toBe(
      '::ffff:192.0.2.1',
    );
    expect(resolveClientIp({ socket: { remoteAddress: '192.0.2.9' } }).ip).toBe(
      '192.0.2.9',
    );
    expect(resolveClientIp(undefined)).toEqual({
      ip: undefined,
      edgeSecretSet: false,
      trusted: false,
      fromCfConnectingIp: false,
    });
  });

  it('given a header sent twice > then its first value is read', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';

    expect(
      resolveClientIp({
        headers: {
          'x-edge-auth': ['edge-secret', 'nope'],
          'cf-connecting-ip': ['203.0.113.24', '198.51.100.7'],
        },
      }),
    ).toEqual({
      ip: '203.0.113.24',
      edgeSecretSet: true,
      trusted: true,
      fromCfConnectingIp: true,
    });
  });

  // #3478 review L3: through the edge but with no cf-connecting-ip, the IP is
  // the caller's own x-forwarded-for text. The rate limiter keeps bucketing on
  // it exactly as before; only the sign-in log reads fromCfConnectingIp.
  it('given the edge secret matches but there is no cf-connecting-ip > then the limiter keeps its key, and the IP is marked as not from cf-connecting-ip', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const req = {
      headers: {
        'x-edge-auth': 'edge-secret',
        'x-forwarded-for': '198.51.100.7, 10.0.0.1',
      },
    };

    expect(resolveClientIp(req)).toEqual({
      ip: '198.51.100.7',
      edgeSecretSet: true,
      trusted: true,
      fromCfConnectingIp: false,
    });
    expect(rateLimitClientKey(req)).toBe('198.51.100.7');
  });
});
