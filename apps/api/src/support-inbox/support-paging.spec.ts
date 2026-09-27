import { Types } from 'mongoose';

import {
  decodeSupportCursor,
  encodeSupportCursor,
  parseSupportPageLimit,
} from './support-paging';

describe('support paging helpers (S4)', () => {
  it('round-trips an opaque cursor within 64 characters', () => {
    const at = new Date('2026-09-27T03:04:05.678Z');
    const id = new Types.ObjectId();
    const cursor = encodeSupportCursor(at, id);

    expect(cursor.length).toBeLessThanOrEqual(64);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = decodeSupportCursor(cursor);
    expect(decoded.at.getTime()).toBe(at.getTime());
    expect(decoded.id.toHexString()).toBe(id.toHexString());
  });

  it.each([
    ['empty', ''],
    ['too long', 'a'.repeat(65)],
    ['bad charset', 'abc$def'],
    ['not our shape', Buffer.from('hello').toString('base64url')],
    ['bad object id', Buffer.from('1700000000000:zz').toString('base64url')],
    [
      'unsafe integer',
      Buffer.from(`99999999999999999:${'a'.repeat(24)}`).toString('base64url'),
    ],
  ])('rejects a %s cursor with 400 INVALID_CURSOR', (_label, raw) => {
    expect(() => decodeSupportCursor(raw)).toThrow(
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({ code: 'INVALID_CURSOR' }),
      }),
    );
  });

  it('defaults the page size and enforces 1..50', () => {
    expect(parseSupportPageLimit(undefined)).toBe(30);
    expect(parseSupportPageLimit('')).toBe(30);
    expect(parseSupportPageLimit('1')).toBe(1);
    expect(parseSupportPageLimit('50')).toBe(50);
    for (const bad of ['0', '51', '-1', '2.5', 'abc', '1e1']) {
      expect(() => parseSupportPageLimit(bad)).toThrow(
        expect.objectContaining({
          status: 400,
          response: expect.objectContaining({ code: 'INVALID_LIMIT' }),
        }),
      );
    }
  });
});
