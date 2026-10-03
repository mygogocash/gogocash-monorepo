import { Types } from 'mongoose';

import { HMAC_ID_MIN_KEY_BYTES, HmacIdError, hmacId } from './hmac-id';

const KEY = Buffer.alloc(HMAC_ID_MIN_KEY_BYTES, 7);
const HEX = '64f0c0ffee0000000000abcd';

function thrown(run: () => unknown): HmacIdError {
  try {
    run();
  } catch (error) {
    return error as HmacIdError;
  }
  throw new Error('expected a throw');
}

describe('hmacId (#3011)', () => {
  it('gives an ObjectId and its 24-hex string the same HMAC, so both stores agree', () => {
    const oid = new Types.ObjectId(HEX);
    expect(hmacId(KEY, oid)).toBe(hmacId(KEY, HEX));
    expect(hmacId(KEY, HEX.toUpperCase())).toBe(hmacId(KEY, HEX));
  });

  it('returns a 64-hex digest that does not contain the id', () => {
    const digest = hmacId(KEY, HEX);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain(HEX);
  });

  it('is keyed: another key gives another digest', () => {
    const other = Buffer.alloc(HMAC_ID_MIN_KEY_BYTES, 8);
    expect(hmacId(other, HEX)).not.toBe(hmacId(KEY, HEX));
  });

  it('accepts a string key of at least 32 bytes', () => {
    const stringKey = 'k'.repeat(HMAC_ID_MIN_KEY_BYTES);
    expect(hmacId(stringKey, HEX)).toBe(
      hmacId(Buffer.from(stringKey, 'utf8'), HEX),
    );
  });

  it('hashes a non-ObjectId string id as given', () => {
    expect(hmacId(KEY, 'guest')).toMatch(/^[0-9a-f]{64}$/);
    expect(hmacId(KEY, 'guest')).not.toBe(hmacId(KEY, 'GUEST'));
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty string', ''],
    ['empty buffer', Buffer.alloc(0)],
  ])('rejects a missing key (%s)', (_label, key) => {
    const error = thrown(() => hmacId(key as never, HEX));
    expect(error).toBeInstanceOf(HmacIdError);
    expect(error.code).toBe('HMAC_KEY_MISSING');
  });

  it('rejects a short key without echoing it', () => {
    const shortKey = 'secret-short-key-material';
    const error = thrown(() => hmacId(shortKey, HEX));
    expect(error).toBeInstanceOf(HmacIdError);
    expect(error.code).toBe('HMAC_KEY_TOO_SHORT');
    expect(error.message).not.toContain(shortKey);
    expect(JSON.stringify(error)).not.toContain(shortKey);
    expect(String(error.stack)).not.toContain(shortKey);

    const shortBuffer = Buffer.alloc(HMAC_ID_MIN_KEY_BYTES - 1, 1);
    expect(thrown(() => hmacId(shortBuffer, HEX)).code).toBe(
      'HMAC_KEY_TOO_SHORT',
    );
  });

  it.each([
    ['empty string', ''],
    ['null', null],
    ['a number', 42],
    ['a plain object', {}],
  ])('rejects an unusable id (%s)', (_label, id) => {
    const error = thrown(() => hmacId(KEY, id as never));
    expect(error).toBeInstanceOf(HmacIdError);
    expect(error.code).toBe('HMAC_ID_INVALID');
  });

  it('never puts the key in the digest', () => {
    const key = 'a'.repeat(40);
    expect(hmacId(key, HEX)).not.toContain(key);
  });
});
