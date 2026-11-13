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
  classifyBuyerId,
  hashBuyerId,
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

// A TEST key: 32 bytes, as hex. Never a real one.
const KEY_HEX = '0123456789abcdef'.repeat(4);
const KEY = Buffer.from(KEY_HEX, 'hex');
const OTHER_KEY = Buffer.from('fedcba9876543210'.repeat(4), 'hex');

const SAMPLES: Array<[string, BuyerIdClass]> = [
  ['tmn.0812345678', 'plain'],
  ['tmn.66812345678', 'plain'],
  ['tmn.0', 'plain'],
  [`tmn.${'7'.repeat(31)}`, 'plain'],
  [`tmn.${'7'.repeat(32)}`, 'hashed'],
  [`tmn.${'7'.repeat(33)}`, 'plain'],
  ['abc.0812345678', 'other_prefix'],
  ['TMN.0812345678', 'look_alike'],
  ['Tmn.0812345678', 'look_alike'],
  [' tmn.0812345678', 'look_alike'],
  ['tmn.0812345678 ', 'look_alike'],
  ['\ttmn.0812345678\n', 'look_alike'],
  ['tmn.0812345678\n', 'look_alike'],
  ['tmn.', 'other'],
  ['tmn.abc', 'other'],
  ['tmn.0812345678x', 'other'],
  ['tmn.081 2345678', 'other'],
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

  it('given the filters Mongo runs > then each agrees with the classification on every sample, trailing newline included', () => {
    const plain = new RegExp(PLAIN_BUYER_ID_REGEX);
    const hashed = new RegExp(HASHED_BUYER_ID_REGEX);
    const lookAlike = new RegExp(LOOK_ALIKE_BUYER_ID_REGEX, 'i');
    const otherPrefix = new RegExp(OTHER_PREFIX_BUYER_ID_REGEX);
    for (const [value, expected] of SAMPLES) {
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
    const key = parseHashKey(KEY_HEX);
    expect(key.length).toBe(32);
    expect(key.equals(KEY)).toBe(true);
  });

  it('given a longer hex key, in either case > then it is accepted', () => {
    expect(parseHashKey(`${KEY_HEX}${KEY_HEX}`.toUpperCase()).length).toBe(64);
  });

  it.each([
    ['nothing', undefined],
    ['an empty string', ''],
    ['31 bytes', '0123456789abcdef'.repeat(3) + '0123456789abcd'],
    ['text that is not hex', 'zz'.repeat(32)],
    ['an odd number of digits', `${KEY_HEX}a`],
    ['one repeated digit', 'a'.repeat(64)],
    ['zeros', '0'.repeat(64)],
    ['two repeated digits', 'ab'.repeat(32)],
    ['spaces around a good key', ` ${KEY_HEX} `],
  ])('given %s > then it is refused', (_name, raw) => {
    expect(() => parseHashKey(raw)).toThrow(HashKeyError);
  });

  it('given a refused key > then the message never carries what was typed', () => {
    for (const raw of ['zz'.repeat(32), 'a'.repeat(64), 'short-secret-value']) {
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
