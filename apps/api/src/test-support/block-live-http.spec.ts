import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

import { blockLiveHttp } from './block-live-http';

describe('blockLiveHttp', () => {
  it('counts a non-loopback https.request and does not open a socket', async () => {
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
