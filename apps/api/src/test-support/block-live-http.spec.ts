import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { blockLiveHttp } from './block-live-http';

describe('blockLiveHttp', () => {
  it('counts a non-loopback https.request, does not open a socket, and restores originals', async () => {
    const originalHttp = http.request;
    const originalHttps = https.request;
    const originalFetch = globalThis.fetch;
    const targets: string[] = [];
    const restore = blockLiveHttp(targets);
    const lookup = jest.spyOn(dns, 'lookup').mockImplementation(((
      _hostname: unknown,
      ...rest: unknown[]
    ) => {
      const callback = rest[rest.length - 1];
      const error = Object.assign(new Error('dns blocked'), {
        code: 'ENOTFOUND',
      });
      if (typeof callback === 'function') {
        process.nextTick(() => callback(error));
      }
    }) as typeof dns.lookup);
    const connect = jest
      .spyOn(net.Socket.prototype, 'connect')
      .mockImplementation(function mockConnect(this: net.Socket) {
        return this;
      });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('request did not fail closed')),
          1000,
        );
        const request = https.request('https://atth.me/synthetic/go');
        request.on('error', () => {
          clearTimeout(timer);
          resolve();
        });
        request.end();
      });
      expect(targets.some((target) => target.includes('atth.me'))).toBe(true);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      restore();
      lookup.mockRestore();
      connect.mockRestore();
    }
    expect(http.request).toBe(originalHttp);
    expect(https.request).toBe(originalHttps);
    expect(globalThis.fetch).toBe(originalFetch);
  });

  it('counts a non-loopback http.request and does not open a socket', async () => {
    const originalHttp = http.request;
    const targets: string[] = [];
    const restore = blockLiveHttp(targets);
    const lookup = jest.spyOn(dns, 'lookup').mockImplementation(((
      _hostname: unknown,
      ...rest: unknown[]
    ) => {
      const callback = rest[rest.length - 1];
      const error = Object.assign(new Error('dns blocked'), {
        code: 'ENOTFOUND',
      });
      if (typeof callback === 'function') {
        process.nextTick(() => callback(error));
      }
    }) as typeof dns.lookup);
    const connect = jest
      .spyOn(net.Socket.prototype, 'connect')
      .mockImplementation(function mockConnect(this: net.Socket) {
        return this;
      });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('http request did not fail closed')),
          1000,
        );
        const request = http.request('http://atth.me/synthetic/go');
        request.on('error', () => {
          clearTimeout(timer);
          resolve();
        });
        request.end();
      });
      expect(targets).toContain('http http://atth.me/synthetic/go');
      expect(connect).not.toHaveBeenCalled();
    } finally {
      restore();
      lookup.mockRestore();
      connect.mockRestore();
    }
    expect(http.request).toBe(originalHttp);
  });

  it('counts and rejects a non-loopback fetch request', async () => {
    const originalFetch = globalThis.fetch;
    const targets: string[] = [];
    const restore = blockLiveHttp(targets);
    try {
      await expect(
        globalThis.fetch('https://atth.me/synthetic/go'),
      ).rejects.toThrow('live HTTP blocked: https://atth.me/synthetic/go');
      expect(targets).toContain('fetch https://atth.me/synthetic/go');
    } finally {
      restore();
    }
    expect(globalThis.fetch).toBe(originalFetch);
  });

  it('lets a loopback request through and leaves the target list empty', () => {
    const original = https.request;
    let calls = 0;
    https.request = (() => {
      calls += 1;
      return {
        on() {
          return this;
        },
        end() {
          return this;
        },
      };
    }) as unknown as typeof https.request;
    const targets: string[] = [];
    const restore = blockLiveHttp(targets);
    try {
      https.request({ hostname: '127.0.0.1', port: 9, path: '/' });
      expect(calls).toBe(1);
      expect(targets).toEqual([]);
    } finally {
      restore();
      https.request = original;
    }
  });
});
