import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildLegacyRewardReconciliationPlan,
  type LegacyRewardReconciliationSnapshot,
} from '../tasks/legacy-reward-reconciliation';
import {
  BUYER_ID_PREFIXES,
  HASHED_BUYER_ID_REGEX,
  HASHED_DIGITS,
  HashInputError,
  HashKeyError,
  LOOK_ALIKE_BUYER_ID_REGEX,
  OTHER_PREFIX_BUYER_ID_REGEX,
  PHONE_BEARING_BUYER_ID_REGEX,
  PLAIN_BUYER_ID_REGEX,
  PUBLISHED_KEY_CHECK_VALUES,
  TMN_PREFIXED_BUYER_ID_REGEX,
  classifyBuyerId,
  hashBuyerId,
  keyCheckValue,
  parseHashKey,
  type BuyerIdClass,
} from '../../scripts/mycashback-buyer-id-hash';

/**
 * #2229 decision 1 (founder, 13 Nov 2026): `usermycashbacks.buyerId` and
 * `conversions.aff_sub1` get one keyed hash, applied the same way to both, so
 * the reward join keeps working. This spec pins the hash itself.
 *
 * Three things matter and none of them may be read off the code under test: the
 * output keeps the shape the reward reconciler recognises (a hash that changed it
 * would quarantine every MyCashback row and block every quest payout), the same
 * input always gives the same output and nothing else does, and a hashed value is
 * never hashed again. The known answers below were computed with Python's own
 * `hmac`, not with this code.
 */

// TEST keys. The first two repeat a block, so `parseHashKey` refuses them (a key
// copied from an example is public); they feed the hash with raw bytes, which the
// hash function accepts, and their check values are pinned below against Python's
// `hmac`. A key that the parser ACCEPTS is never written in this file: the parser
// tests make theirs at run time, with a secure random generator, because a key in
// a spec is a key anyone with the repository can use (privacy review of #6303, N1).
// The one exception is the list of published keys further down, which exists to
// prove that the parser refuses each of them.
const KEY_HEX = '0123456789abcdef'.repeat(4);
const KEY = Buffer.from(KEY_HEX, 'hex');
const OTHER_KEY_HEX = 'fedcba9876543210'.repeat(4);
const OTHER_KEY = Buffer.from(OTHER_KEY_HEX, 'hex');
const PARSE_KEY_HEX = randomBytes(32).toString('hex');
const OTHER_PARSE_KEY_HEX = randomBytes(32).toString('hex');

// Every character JavaScript's `\s` and `trim()` treat as white space, as code
// points. This is a second, hand-written copy: a test below proves it against the
// engine itself over the whole BMP, and the regex sources are compared with this
// list, never with what they were built from. Code points, not escapes, so no
// editor can turn them into invisible characters in this file.
const ASCII_WHITE_SPACE = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20];
const UNICODE_WHITE_SPACE = [
  0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
  0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  0xfeff,
];
const ch = (code: number) => String.fromCharCode(code);
const NBSP = ch(0x00a0);
const BOM = ch(0xfeff);
const LINE_SEPARATOR = ch(0x2028);
const IDEOGRAPHIC_SPACE = ch(0x3000);
// A phone written in another script is still a phone.
const THAI_DIGITS = Array.from({ length: 10 }, (_, n) => ch(0x0e50 + n)).join(
  '',
);
const FULL_WIDTH_DIGITS = Array.from({ length: 10 }, (_, n) =>
  ch(0xff10 + n),
).join('');

const SAMPLES: Array<[string, BuyerIdClass]> = [
  ['tmn.0812345678', 'plain'],
  ['tmn.66812345678', 'plain'],
  ['tmn.0', 'plain'],
  [`tmn.${'7'.repeat(31)}`, 'plain'],
  [`tmn.${'7'.repeat(32)}`, 'hashed'],
  [`tmn.${'7'.repeat(33)}`, 'plain'],
  ['abc.0812345678', 'other_prefix'],
  ['tmnx.0812345678', 'other_prefix'],
  ['TMN.0812345678', 'look_alike'],
  ['Tmn.0812345678', 'look_alike'],
  [' tmn.0812345678', 'look_alike'],
  ['tmn.0812345678 ', 'look_alike'],
  ['\ttmn.0812345678\n', 'look_alike'],
  ['tmn.0812345678\n', 'look_alike'],
  // White space that only JavaScript's `\s` knows: the reward reconciler's and
  // Transactions' `trim()` strip it, so each of these joins a phone id there.
  [`${NBSP}tmn.0812345678`, 'look_alike'],
  [`tmn.0812345678${NBSP}`, 'look_alike'],
  [`${BOM}tmn.0812345678`, 'look_alike'],
  [`tmn.0812345678${LINE_SEPARATOR}`, 'look_alike'],
  [`${IDEOGRAPHIC_SPACE}tmn.0812345678`, 'look_alike'],
  [`${ch(0x0b)}tmn.0812345678${ch(0x0c)}`, 'look_alike'],
  [`${NBSP}TMN.0812345678${ch(0x2029)}`, 'look_alike'],
  [`${NBSP}tmn.${'7'.repeat(32)}${NBSP}`, 'look_alike'],
  // Not white space to JavaScript, so not padding: no reader trims them.
  [`${ch(0x200b)}tmn.0812345678`, 'other'],
  [`${ch(0x180e)}tmn.0812345678`, 'other'],
  [`${ch(0x0085)}tmn.0812345678`, 'other'],
  // Begins like a phone id and is none: reported, never rewritten.
  ['tmn.', 'tmn_other'],
  ['tmn.abc', 'tmn_other'],
  ['tmn.0812345678x', 'tmn_other'],
  ['tmn.081 2345678', 'tmn_other'],
  ['tmn.081-234-5678', 'tmn_other'],
  ['tmn.+66812345678', 'tmn_other'],
  [`tmn.${THAI_DIGITS}`, 'tmn_other'],
  [`tmn.${FULL_WIDTH_DIGITS}`, 'tmn_other'],
  [` TMN.0812345678x ${NBSP}`, 'tmn_other'],
  ['tmn-0812345678', 'other'],
  ['user_id:65a1b2c3d4e5f60718293a4b', 'other'],
  ['65a1b2c3d4e5f60718293a4b', 'other'],
  ['', 'other'],
];

describe('mycashback-buyer-id-hash: which values are ids', () => {
  it.each(SAMPLES)('given %j > then it is %s', (value, expected) => {
    expect(classifyBuyerId(value)).toBe(expected);
  });

  it.each([[null], [undefined], [812345678], [{}], [[]], [['tmn.0812345678']]])(
    'given %j, which is not text > then it is not an id',
    (value) => {
      expect(classifyBuyerId(value)).toBe('other');
    },
  );

  it('given the prefixes > then they are the allowlist the reward reconciler itself uses', () => {
    // `MYCASHBACK_BUYER_PREFIXES` is private to legacy-reward-reconciliation.ts,
    // so it is read as source text: a prefix added there without a decision here
    // fails this test instead of passing it.
    const source = readFileSync(
      join(__dirname, '../tasks/legacy-reward-reconciliation.ts'),
      'utf8',
    );
    const declared = /MYCASHBACK_BUYER_PREFIXES = new Set\(\[([^\]]*)\]\)/.exec(
      source,
    );
    expect(declared).not.toBeNull();
    const reconcilerPrefixes = [
      ...(declared?.[1] ?? '').matchAll(/'([a-z]+)'/g),
    ]
      .map((match) => match[1])
      .sort();
    expect(reconcilerPrefixes.length).toBeGreaterThan(0);
    expect([...BUYER_ID_PREFIXES].sort()).toEqual(reconcilerPrefixes);
    expect([...BUYER_ID_PREFIXES]).toEqual(['tmn']);
  });

  // JavaScript's reading only: these are the same source strings the Mongo
  // queries carry, but run here by V8. What the server's own engine makes of
  // them is proved in migrate-mycashback-buyer-id-hash.mongo.spec.ts, and what
  // it would make of `\s` is emulated in the describe block after this one.
  it('given the regex sources, run in JavaScript > then each agrees with the classification on every sample, trailing newline included', () => {
    const plain = new RegExp(PLAIN_BUYER_ID_REGEX);
    const hashed = new RegExp(HASHED_BUYER_ID_REGEX);
    const lookAlike = new RegExp(LOOK_ALIKE_BUYER_ID_REGEX, 'i');
    const otherPrefix = new RegExp(OTHER_PREFIX_BUYER_ID_REGEX);
    const tmnPrefixed = new RegExp(TMN_PREFIXED_BUYER_ID_REGEX, 'i');
    for (const [value, expected] of SAMPLES) {
      // Every value that begins like a phone id, after any padding, whatever
      // follows: the census subtracts the phone-shaped ones to report the rest.
      expect({ value, tmnPrefixed: tmnPrefixed.test(value) }).toEqual({
        value,
        tmnPrefixed: ['plain', 'hashed', 'look_alike', 'tmn_other'].includes(
          expected,
        ),
      });
      expect({ value, otherPrefix: otherPrefix.test(value) }).toEqual({
        value,
        otherPrefix: expected === 'other_prefix',
      });
      expect({ value, plain: plain.test(value) }).toEqual({
        value,
        plain: expected === 'plain',
      });
      expect({ value, hashed: hashed.test(value) }).toEqual({
        value,
        hashed: expected === 'hashed',
      });
      // The look-alike filter matches every spelling of a phone id; the census
      // subtracts the two exact ones.
      expect({ value, lookAlike: lookAlike.test(value) }).toEqual({
        value,
        lookAlike: ['plain', 'hashed', 'look_alike'].includes(expected),
      });
    }
  });
});

describe('mycashback-buyer-id-hash: white space on both engines', () => {
  // JavaScript's `\s` and `trim()` know 25 white-space characters in the BMP.
  // MongoDB's regex engine (PCRE2 without UCP) reads `\s` as the six ASCII ones.
  // The reward reconciler and Transactions `trim()` an id, so a value padded with
  // a no-break space, a byte order mark, U+2028 or U+3000 joins a phone id there
  // and stays invisible to a server filter that only says `\s`. These tests read
  // each source the way the server does: `\s` becomes the six ASCII characters,
  // and `[\s\S]` (any character) is left alone.
  const toMongoReading = (source: string): string => {
    const ascii = '\\t\\n\\x0B\\f\\r ';
    const anyCharacter = '[\\s\\S]';
    return source
      .split(anyCharacter)
      .map((part) => {
        let out = '';
        let inClass = false;
        for (let i = 0; i < part.length; i += 1) {
          const c = part[i];
          if (c === '\\') {
            const next = part[i + 1] ?? '';
            i += 1;
            out +=
              next === 's' ? (inClass ? ascii : `[${ascii}]`) : `\\${next}`;
          } else {
            if (c === '[') inClass = true;
            if (c === ']') inClass = false;
            out += c;
          }
        }
        return out;
      })
      .join(anyCharacter);
  };
  const whiteSpace = [...ASCII_WHITE_SPACE, ...UNICODE_WHITE_SPACE];
  const label = (code: number) => `U+${code.toString(16).padStart(4, '0')}`;
  const isWhiteSpace = new Set(whiteSpace);
  const PHONE = 'tmn.0812345678';
  const HASH = `tmn.${'7'.repeat(32)}`;

  it("given the hand-written list > then it is exactly what JavaScript's \\s and trim() treat as white space over the whole BMP", () => {
    const bySlashS: number[] = [];
    const byTrim: number[] = [];
    for (let code = 0; code < 0x10000; code += 1) {
      const c = ch(code);
      if (/\s/.test(c)) bySlashS.push(code);
      if (`x${c}`.trim() !== `x${c}` && `${c}x`.trim() !== `${c}x`) {
        byTrim.push(code);
      }
    }
    const listed = [...whiteSpace].sort((a, b) => a - b);
    expect(bySlashS).toEqual(listed);
    expect(byTrim).toEqual(listed);
  });

  it('given a phone id padded with any character JavaScript trims > then it is a look-alike, the reading the reconciler has of it', () => {
    const wrong: string[] = [];
    for (const code of whiteSpace) {
      for (const value of [
        `${ch(code)}${PHONE}`,
        `${PHONE}${ch(code)}`,
        `${ch(code)}${PHONE}${ch(code)}`,
      ]) {
        if (classifyBuyerId(value) !== 'look_alike') wrong.push(label(code));
      }
    }
    expect(wrong).toEqual([]);
  });

  it('given Mongo reads \\s as ASCII only > then the look-alike source still matches a phone id padded with any character JavaScript trims', () => {
    const lookAlike = new RegExp(
      toMongoReading(LOOK_ALIKE_BUYER_ID_REGEX),
      'i',
    );
    const missed = new Set<string>();
    for (const code of whiteSpace) {
      for (const value of [
        `${ch(code)}${PHONE}`,
        `${PHONE}${ch(code)}`,
        `${ch(code)}${HASH}${ch(code)}`,
      ]) {
        if (!lookAlike.test(value)) missed.add(label(code));
      }
    }
    expect([...missed]).toEqual([]);
  });

  it('given Mongo reads \\s as ASCII only > then the phone-bearing source counts a padded phone and never a padded hash', () => {
    const bearing = new RegExp(
      toMongoReading(PHONE_BEARING_BUYER_ID_REGEX),
      'i',
    );
    const wrong = new Set<string>();
    for (const code of whiteSpace) {
      const c = ch(code);
      if (!bearing.test(`${c}${PHONE}${c}`)) wrong.add(`${label(code)} phone`);
      if (bearing.test(`${c}${HASH}${c}`)) wrong.add(`${label(code)} hash`);
    }
    expect([...wrong]).toEqual([]);
  });

  it('given Mongo reads \\s as ASCII only > then the prefix source finds a padded id that is no phone, whatever the padding', () => {
    const prefixed = new RegExp(
      toMongoReading(TMN_PREFIXED_BUYER_ID_REGEX),
      'i',
    );
    const missed = new Set<string>();
    for (const code of whiteSpace) {
      if (!prefixed.test(`${ch(code)}TMN.081 2345678`)) missed.add(label(code));
    }
    expect([...missed]).toEqual([]);
  });

  it('given any other character in the BMP > then no source reads it as padding, so the server never counts what no reader trims', () => {
    const sources = [
      new RegExp(toMongoReading(LOOK_ALIKE_BUYER_ID_REGEX), 'i'),
      new RegExp(toMongoReading(PHONE_BEARING_BUYER_ID_REGEX), 'i'),
      new RegExp(toMongoReading(TMN_PREFIXED_BUYER_ID_REGEX), 'i'),
    ];
    const over = new Set<string>();
    for (let code = 0; code < 0x10000; code += 1) {
      if (isWhiteSpace.has(code)) continue;
      const c = ch(code);
      for (const regex of sources) {
        if (regex.test(`${c}${PHONE}`)) over.add(label(code));
      }
      // A digit after the id is part of the id, not padding.
      if (code >= 0x30 && code <= 0x39) continue;
      for (const regex of sources.slice(0, 2)) {
        if (regex.test(`${PHONE}${c}`)) over.add(label(code));
      }
    }
    expect([...over]).toEqual([]);
  });
});

describe('mycashback-buyer-id-hash: which ids still carry a phone', () => {
  // The Minimise script counts, in the rows it strips, the buyer ids that still
  // carry the member's phone. After the migration a hashed id must not be counted:
  // it has the shape of a phone id and holds no phone. Written out value by
  // value, not derived from the classification.
  const CARRIES: Array<[string, boolean]> = [
    ['tmn.0812345678', true],
    ['tmn.66812345678', true],
    ['tmn.0', true],
    [`tmn.${'7'.repeat(15)}`, true],
    [`tmn.${'7'.repeat(31)}`, true],
    [`tmn.${'7'.repeat(32)}`, false],
    [`tmn.${'7'.repeat(33)}`, true],
    ['TMN.0812345678', true],
    ['Tmn.66812345678', true],
    [' tmn.0812345678', true],
    ['tmn.0812345678 ', true],
    ['tmn.0812345678\n', true],
    // Padded with white space only JavaScript's `\s` knows: still a phone.
    [`${NBSP}tmn.0812345678`, true],
    [`tmn.0812345678${NBSP}`, true],
    [`${BOM}tmn.0812345678`, true],
    [`tmn.0812345678${LINE_SEPARATOR}`, true],
    [`${IDEOGRAPHIC_SPACE}TMN.66812345678`, true],
    [`${NBSP}tmn.${'7'.repeat(32)}${NBSP}`, false],
    [`${BOM}tmn.${'7'.repeat(32)}`, false],
    [`${ch(0x200b)}tmn.0812345678`, false],
    [`TMN.${'7'.repeat(32)}`, false],
    [` tmn.${'7'.repeat(32)} `, false],
    ['abc.0812345678', false],
    ['tmn.', false],
    ['tmn.abc', false],
    ['tmn.0812345678x', false],
    ['BUYER-2', false],
    ['user_id:65a1b2c3d4e5f60718293a4b', false],
    ['', false],
  ];

  it.each(CARRIES)(
    'given %j > then it carries a phone: %s',
    (value, expected) => {
      expect(new RegExp(PHONE_BEARING_BUYER_ID_REGEX, 'i').test(value)).toBe(
        expected,
      );
    },
  );

  it('given a value the hash made > then it never carries a phone', () => {
    for (const phone of ['0812345678', '66812345678', '1']) {
      const hashed = hashBuyerId(KEY, `tmn.${phone}`);
      expect(new RegExp(PHONE_BEARING_BUYER_ID_REGEX, 'i').test(hashed)).toBe(
        false,
      );
    }
  });
});

describe('mycashback-buyer-id-hash: the hash', () => {
  // Computed with Python's `hmac` and `hashlib`, a second implementation:
  // HMAC-SHA256 over "gogocash:mycashback-buyer-id:v1\n" and the id, the first 16
  // bytes read as a number, modulo 10**32, left-padded with zeros.
  it.each([
    ['tmn.0812345678', 'tmn.13736096074126452921966733584550'],
    ['tmn.66812345678', 'tmn.21923658861619271333594007728143'],
    ['tmn.1', 'tmn.10673040072714057179496979876006'],
  ])('given %s > then the known answer is %s', (plain, expected) => {
    expect(hashBuyerId(KEY, plain)).toBe(expected);
  });

  it('given another key > then the same id gives another value', () => {
    expect(hashBuyerId(OTHER_KEY, 'tmn.0812345678')).toBe(
      'tmn.64271316521713797620876629043759',
    );
    expect(hashBuyerId(OTHER_KEY, 'tmn.0812345678')).not.toBe(
      hashBuyerId(KEY, 'tmn.0812345678'),
    );
  });

  it('given the same id twice > then the same value, which is the whole point: the two collections must agree', () => {
    expect(hashBuyerId(KEY, 'tmn.0812345678')).toBe(
      hashBuyerId(KEY, 'tmn.0812345678'),
    );
  });

  it('given any id > then the value keeps the shape the reward reconciler recognises', () => {
    // The reconciler reads `/^[a-z]+\.\d+$/` after a trim and an allowlist of
    // prefixes (legacy-reward-reconciliation.ts). The same regex is written out
    // here: a hash with a letter in it would stop being recognised.
    for (const phone of ['0', '0812345678', '66812345678', '999999999999999']) {
      const value = hashBuyerId(KEY, `tmn.${phone}`);
      expect(value).toMatch(/^[a-z]+\.\d+$/);
      expect(value).toMatch(new RegExp(`^tmn\\.\\d{${HASHED_DIGITS}}$`));
      expect(classifyBuyerId(value)).toBe('hashed');
    }
    expect(HASHED_DIGITS).toBe(32);
  });

  it('given a phone has at most 15 digits > then 32 digits cannot be one, so a hashed id is never mistaken for a plain one', () => {
    expect(HASHED_DIGITS).toBeGreaterThan(15);
    const phone15 = `tmn.${'9'.repeat(15)}`;
    expect(classifyBuyerId(phone15)).toBe('plain');
  });

  it('given 3,000 ids > then every value is exactly 32 digits with leading zeros kept, so no hash is ever read as a plain id', () => {
    // About one value in ten starts with a zero. Without the padding such a
    // value is 31 digits long, reads as a plain id, and a rerun would hash it.
    let withLeadingZero = 0;
    for (let n = 0; n < 3000; n += 1) {
      const value = hashBuyerId(KEY, `tmn.${String(66900000000 + n)}`);
      expect(value).toMatch(/^tmn\.\d{32}$/);
      expect(classifyBuyerId(value)).toBe('hashed');
      if (value.startsWith('tmn.0')) withLeadingZero += 1;
    }
    // The padding is exercised, not assumed.
    expect(withLeadingZero).toBeGreaterThan(100);
  });

  it('given 50,000 different ids > then no two share a value', () => {
    const seen = new Set<string>();
    for (let n = 0; n < 50_000; n += 1) {
      seen.add(hashBuyerId(KEY, `tmn.${String(66800000000 + n)}`));
    }
    expect(seen.size).toBe(50_000);
  });

  it('given ids that differ only in the prefix > then they hash apart', () => {
    // Not reachable with one prefix, but the input is the whole id: pinned so a
    // later allowlist does not make two buyers one.
    const a = hashBuyerId(KEY, 'tmn.0812345678');
    expect(a).not.toBe(hashBuyerId(KEY, 'tmn.0812345679'));
  });

  it.each([
    ['an already hashed id', `tmn.${'7'.repeat(32)}`],
    ['an id with another prefix', 'abc.0812345678'],
    ['upper case', 'TMN.0812345678'],
    ['a padded id', ' tmn.0812345678'],
    ['text', 'user_id:65a1b2c3d4e5f60718293a4b'],
  ])(
    'given %s > then it refuses, and the message holds no value',
    (_name, value) => {
      let thrown: unknown;
      try {
        hashBuyerId(KEY, value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(HashInputError);
      expect((thrown as Error).message).not.toBe('');
      expect((thrown as Error).message).not.toContain(value.trim());
    },
  );

  it('given a hashed id fed in again > then it is refused, never hashed twice', () => {
    const once = hashBuyerId(KEY, 'tmn.0812345678');
    expect(() => hashBuyerId(KEY, once)).toThrow(HashInputError);
  });
});

describe('mycashback-buyer-id-hash: the key', () => {
  it('given 64 hex digits > then it is the 32 bytes they spell', () => {
    const key = parseHashKey(PARSE_KEY_HEX);
    expect(key.length).toBe(32);
    expect(key.equals(Buffer.from(PARSE_KEY_HEX, 'hex'))).toBe(true);
  });

  it('given a longer hex key, in either case > then it is accepted, and upper case decodes to the same bytes', () => {
    const long = `${PARSE_KEY_HEX}${OTHER_PARSE_KEY_HEX}`;
    expect(parseHashKey(long.toUpperCase()).length).toBe(64);
    expect(
      parseHashKey(PARSE_KEY_HEX.toUpperCase()).equals(
        parseHashKey(PARSE_KEY_HEX),
      ),
    ).toBe(true);
  });

  it.each([
    ['nothing', undefined],
    ['an empty string', ''],
    ['31 bytes', PARSE_KEY_HEX.slice(0, 62)],
    ['text that is not hex', 'zz'.repeat(32)],
    ['an odd number of digits', `${PARSE_KEY_HEX}a`],
    ['one repeated digit', 'a'.repeat(64)],
    ['zeros', '0'.repeat(64)],
    ['two repeated digits', 'ab'.repeat(32)],
    ['spaces around a good key', ` ${PARSE_KEY_HEX} `],
  ])('given %s > then it is refused', (_name, raw) => {
    expect(() => parseHashKey(raw)).toThrow(HashKeyError);
  });

  // The two keys this repository's own specs used before this check: public, and
  // anyone holding the database could enumerate every Thai mobile number with one.
  it.each([
    ['the first spec key', KEY_HEX],
    ['the second spec key', OTHER_KEY_HEX],
    ['a short block repeated', '01234567'.repeat(8)],
    ['a longer key made of one block twice', PARSE_KEY_HEX.repeat(2)],
    [
      'one half of a good key written twice',
      PARSE_KEY_HEX.slice(0, 32).repeat(2),
    ],
    ['a block of 16 repeated eight times', '0123456789abcdef'.repeat(8)],
    // The same bytes, so the same key: spelling a block in another case the second
    // time does not make it a different one.
    [
      'a block that repeats once the case is ignored',
      'abcdef0123456789ABCDEF0123456789' + 'ABCDEF0123456789abcdef0123456789',
    ],
  ])(
    'given %s, which repeats a shorter block > then it is refused',
    (_name, raw) => {
      let thrown: unknown;
      try {
        parseHashKey(raw);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(HashKeyError);
      expect((thrown as Error).message).toMatch(/repeats/);
      expect((thrown as Error).message).not.toContain(raw);
    },
  );

  // The digit-diversity threshold is exactly 8 different digits, pinned from both
  // sides, and it is measured after lower-casing. Each key is 64 digits made at run
  // time from the digits named, in a random order, so it repeats no shorter block
  // and is no key anyone published: only the threshold can decide.
  const keyOfDigits = (digits: string): string => {
    const pick = () => digits[randomInt(digits.length)];
    return `${digits}${Array.from({ length: 64 - digits.length }, pick).join('')}`;
  };
  it('given 7 different digits > then it is refused; given 8 > then it is accepted', () => {
    const seven = keyOfDigits('0123456');
    const eight = keyOfDigits('01234567');
    expect(seven).toHaveLength(64);
    expect(eight).toHaveLength(64);
    expect(new Set(seven).size).toBe(7);
    expect(new Set(eight).size).toBe(8);
    expect(() => parseHashKey(seven)).toThrow(/different digits/);
    expect(() => parseHashKey(eight)).not.toThrow();
  });

  it('given digits that are 8 different characters only by their case > then it is refused: the count is taken in lower case', () => {
    const mixed = `${'aAbBcCdD'.repeat(7)}aAbBcCdA`;
    expect(mixed).toHaveLength(64);
    expect(new Set(mixed).size).toBe(8);
    expect(new Set(mixed.toLowerCase()).size).toBe(4);
    expect(() => parseHashKey(mixed)).toThrow(HashKeyError);
  });

  it('given a refused key > then the message never carries what was typed', () => {
    for (const raw of [
      'zz'.repeat(32),
      'a'.repeat(64),
      KEY_HEX,
      'short-secret-value',
    ]) {
      let thrown: unknown;
      try {
        parseHashKey(raw);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(HashKeyError);
      expect((thrown as Error).message).not.toBe('');
      expect((thrown as Error).message).not.toContain(raw);
    }
  });
});

// The keys that an earlier round of this PR committed to its specs. They stay in
// the branch history, so anyone can read them, and each one was valid to the
// parser. Each is listed with its key check value, which Python's `hmac` computed
// (not this code). `parseHashKey` refuses every one by that value.
const PUBLISHED_KEYS: ReadonlyArray<{
  name: string;
  hex: string;
  check: string;
}> = [
  {
    name: 'the old CLI apply key',
    hex:
      '00112233445566778899aabbccddeeff' + 'ffeeddccbbaa99887766554433221100',
    check: '08493309',
  },
  {
    name: 'the old second parser key',
    hex:
      'a1b2c3d4e5f60718293a4b5c6d7e8f90' + '0918f7e6d5c4b3a2918273645546372a',
    check: 'ffe88f85',
  },
  {
    name: 'the old eight-digit key',
    hex: `${'0123456'.repeat(9)}7`,
    check: 'f65f19d9',
  },
  {
    name: 'the old 128-digit key',
    hex:
      '00112233445566778899aabbccddeeff' +
      'ffeeddccbbaa99887766554433221100' +
      'a1b2c3d4e5f60718293a4b5c6d7e8f90' +
      '0918f7e6d5c4b3a2918273645546372a',
    check: 'f37b53f3',
  },
];

describe('mycashback-buyer-id-hash: keys that were committed to the specs', () => {
  it('the refused check values are exactly the six of the committed keys', () => {
    expect([...PUBLISHED_KEY_CHECK_VALUES].sort()).toEqual(
      [
        '215469ee',
        'c259a202',
        '08493309',
        'ffe88f85',
        'f65f19d9',
        'f37b53f3',
      ].sort(),
    );
  });

  it.each(PUBLISHED_KEYS)(
    'given $name, which is valid to the shape rules > then its check value is the known answer, and it is refused without being repeated',
    ({ hex, check }) => {
      expect(keyCheckValue(Buffer.from(hex, 'hex'))).toBe(check);
      for (const raw of [hex, hex.toUpperCase()]) {
        let thrown: unknown;
        try {
          parseHashKey(raw);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(HashKeyError);
        expect((thrown as Error).message).toMatch(/committed|published/);
        expect((thrown as Error).message).not.toContain(raw);
        expect((thrown as Error).message).not.toContain(check);
      }
    },
  );

  it('given a fresh random key > then it is accepted', () => {
    for (let i = 0; i < 20; i += 1) {
      const hex = randomBytes(32).toString('hex');
      expect(parseHashKey(hex).equals(Buffer.from(hex, 'hex'))).toBe(true);
    }
  });

  // The runs of 64 or more hex digits in this PR's spec files, with a string
  // written in pieces ('abc' + 'def') joined first. Every one must be refused:
  // a key that the parser accepts, committed in a spec, is a public key.
  const joinPieces = (source: string) =>
    source.replace(/(['"`])\s*\+\s*\1/g, '');
  const hexRuns = (source: string) =>
    joinPieces(source).match(/[0-9a-fA-F]{64,}/g) ?? [];

  it('the extractor joins a key written in pieces', () => {
    expect(hexRuns(`const k = 'aa11bb22' + 'cc33dd44'.repeat(1);`)).toEqual([]);
    expect(
      hexRuns(`const k =\n  '${'ab'.repeat(16)}' +\n  '${'cd'.repeat(16)}';`),
    ).toEqual([`${'ab'.repeat(16)}${'cd'.repeat(16)}`]);
    expect(hexRuns(`x = "${'ef'.repeat(40)}"`)).toEqual(['ef'.repeat(40)]);
  });

  const SPEC_FILES = [
    'mycashback-buyer-id-hash.spec.ts',
    'migrate-mycashback-buyer-id-hash.spec.ts',
    'migrate-mycashback-buyer-id-hash.cli.spec.ts',
    'migrate-mycashback-buyer-id-hash.mongo.spec.ts',
    'minimise-usermycashbacks.spec.ts',
    'minimise-usermycashbacks.mongo.spec.ts',
  ];

  it('given every run of 64 or more hex digits in the PR spec files > then parseHashKey refuses each one', () => {
    const found: string[] = [];
    for (const file of SPEC_FILES) {
      for (const run of hexRuns(readFileSync(join(__dirname, file), 'utf8'))) {
        found.push(run);
      }
    }
    // The scan sees the published keys written above, so it is not looking at nothing.
    expect(found.length).toBeGreaterThanOrEqual(3);
    for (const run of found) {
      expect(() => parseHashKey(run)).toThrow(HashKeyError);
    }
  });
});

describe('mycashback-buyer-id-hash: the key check value', () => {
  // HMAC-SHA256 of the label "gogocash:mycashback-buyer-id:key-check:v1" under the
  // key, the first 8 hex digits. Computed with Python's `hmac`, a second
  // implementation. It is printed by every run that has the key, and an apply must
  // be given it back (`--confirm-key-check`), so two steps cannot use two keys.
  // The value comes before the key in each row, so the test title names the
  // answer and not the bytes of the key.
  it.each([
    ['the first spec key', '215469ee', KEY],
    ['the second spec key', 'c259a202', OTHER_KEY],
  ])('given %s > then the known answer is %s', (_name, expected, key) => {
    expect(keyCheckValue(key)).toBe(expected);
  });

  it('given any key > then it is 8 lower-case hex digits, and the same key always gives the same value', () => {
    for (const key of [KEY, OTHER_KEY]) {
      expect(keyCheckValue(key)).toMatch(/^[0-9a-f]{8}$/);
      expect(keyCheckValue(key)).toBe(keyCheckValue(Buffer.from(key)));
    }
  });

  it('given two keys > then the values differ, which is what lets a second step tell a wrong key', () => {
    expect(keyCheckValue(KEY)).not.toBe(keyCheckValue(OTHER_KEY));
    expect(keyCheckValue(parseHashKey(PARSE_KEY_HEX))).not.toBe(
      keyCheckValue(parseHashKey(OTHER_PARSE_KEY_HEX)),
    );
  });
});

describe('mycashback-buyer-id-hash: the reward reconciler still reads the hashed ids', () => {
  // Through the reconciler's own planner, not a copy of its rules. Two buyers
  // bought something: one linked a GoGoCash account, one did not. The linked one
  // stays in scope and the unlinked one is excluded, whether the ids are plain or
  // hashed.
  const BUYERS = { linked: 'tmn.0812345001', unlinked: 'tmn.0812345002' };

  const conversion = (id: string, affSub1: string, status = 'approved') =>
    ({
      _id: id,
      conversion_id: id,
      aff_sub1: affSub1,
      offer_name: 'merchant',
      currency: 'THB',
      sale_amount: 120,
      payout: 5,
      conversion_status: status,
      datetime_conversion: new Date('2026-01-12T00:00:00.000Z'),
    }) as never;

  const snapshotFor = (ids: {
    linked: string;
    unlinked: string;
  }): LegacyRewardReconciliationSnapshot => ({
    quests: [],
    points: [],
    conversions: [
      conversion('c-linked', ids.linked),
      conversion('c-unlinked', ids.unlinked),
      conversion('c-rejected', ids.unlinked, 'rejected'),
    ],
    socialRewards: [],
    rewardLists: [],
    manifests: [],
    myCashbackLinks: [{ buyer_id: ids.linked, user_id: 'user-1' }],
  });

  // Lazy, so a missing hash fails the test that needs it and not the whole file.
  const hashedIds = () => ({
    linked: hashBuyerId(KEY, BUYERS.linked),
    unlinked: hashBuyerId(KEY, BUYERS.unlinked),
  });
  const now = new Date('2026-02-02T00:00:00.000Z');

  it('given plain ids > then the unlinked buyer is the one excluded (the baseline)', () => {
    const plan = buildLegacyRewardReconciliationPlan(snapshotFor(BUYERS), now);
    expect(plan.counts.mycashback_conversions_excluded).toBe(1);
  });

  it('given hashed ids > then the plan has the same counts, the same exclusion and the same quarantine as with plain ids', () => {
    const plain = buildLegacyRewardReconciliationPlan(snapshotFor(BUYERS), now);
    const hashed = buildLegacyRewardReconciliationPlan(
      snapshotFor(hashedIds()),
      now,
    );
    expect(hashed.counts).toEqual(plain.counts);
    expect(hashed.counts.mycashback_conversions_excluded).toBe(1);
    expect(hashed.quarantine.map((q) => q.reason).sort()).toEqual(
      plain.quarantine.map((q) => q.reason).sort(),
    );
  });

  it('given a hash that is not digits > then the same test fails, which is what it is there to catch', () => {
    // The control: a hex hash is a perfectly good hash and the wrong shape. The
    // reconciler stops recognising the rows as MyCashback, so the exclusion goes.
    const hex = (id: string) => `tmn.${'ab'.repeat(16)}${id.slice(-2)}`;
    const broken = buildLegacyRewardReconciliationPlan(
      snapshotFor({
        linked: hex(BUYERS.linked),
        unlinked: hex(BUYERS.unlinked),
      }),
      now,
    );
    const plain = buildLegacyRewardReconciliationPlan(snapshotFor(BUYERS), now);
    expect(broken.counts).not.toEqual(plain.counts);
  });
});
