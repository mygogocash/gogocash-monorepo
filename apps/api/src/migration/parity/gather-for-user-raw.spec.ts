import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspect } from 'node:util';
import mongoose, { Types } from 'mongoose';

import { hmacId } from '../hmac-id';
import {
  type ReadOnlyCollection,
  type ReadOnlySource,
  readOnlySource,
} from '../read-only-source';
import {
  PDPA_DELEGATE_SECTIONS,
  PDPA_MODEL_SECTIONS,
  RAW_GATHER_SECTIONS,
  REQUIRED_EXTRA_SECTIONS,
  RawGatherError,
  type SectionName,
  describeRawGather,
  gatherForUserRaw,
  selectRawGatherer,
} from './gather-for-user-raw';

const SRC = resolve(__dirname, '../..');
const KEY = Buffer.alloc(32, 5);
const { BSON } = mongoose.mongo;

type Doc = Record<string, unknown>;
type Fixtures = Record<string, Doc[]>;

function source(path: string): string {
  return readFileSync(resolve(SRC, path), 'utf8');
}

/** Whitespace-collapsed source, so a reflow does not break a pin. */
function flat(path: string): string {
  return source(path).replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------
// A recording fake source: equality (type-sensitive), $in and $or only.
// ---------------------------------------------------------------------------

function isOid(value: unknown): value is Types.ObjectId {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function same(a: unknown, b: unknown): boolean {
  if (isOid(a) || isOid(b)) {
    return isOid(a) && isOid(b) && a.toHexString() === b.toHexString();
  }
  return a === b;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Doc[]).some((branch) => matches(doc, branch));
    }
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    const value = doc[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !isOid(condition)
    ) {
      const operators = Object.entries(condition as Doc);
      return operators.every(([op, arg]) => {
        if (op === '$in') {
          return (arg as unknown[]).some((item) => same(value, item));
        }
        throw new Error(`fake: unsupported ${op}`);
      });
    }
    return same(value, condition);
  });
}

type Call = { collection: string; method: string; filter?: Doc; options?: Doc };

function fakeSource(fixtures: Fixtures) {
  const calls: Call[] = [];
  const src: ReadOnlySource = {
    collection(name: string) {
      const record = (method: string, filter?: Doc, options?: Doc) =>
        calls.push({ collection: name, method, filter, options });
      return {
        find: (async (filter: Doc, options: Doc) => {
          record('find', filter, options);
          const rows = (fixtures[name] ?? [])
            .filter((doc) => matches(doc, filter))
            .sort((a, b) =>
              String((a._id as Types.ObjectId).toHexString()).localeCompare(
                (b._id as Types.ObjectId).toHexString(),
              ),
            );
          return options.raw
            ? rows.map((doc) => new Uint8Array(BSON.serialize(doc)))
            : rows;
        }) as ReadOnlyCollection['find'],
        countDocuments: async (filter: Doc) => {
          record('countDocuments', filter);
          return 0;
        },
        aggregate: async () => {
          record('aggregate');
          return [];
        },
      };
    },
  };
  return { src, calls };
}

// ---------------------------------------------------------------------------
// Synthetic members
// ---------------------------------------------------------------------------

// Ids carry a-f digits, so an uppercase spelling differs from the canonical one.
let next = 0xabc100;
const oid = () => new Types.ObjectId((next++).toString(16).padStart(24, '0'));

const member = oid();
const other = oid();
const linkedMcb = oid();
const unlinkedMcb = oid();
const memberThread = oid();
const inAppThread = oid();
const otherThread = oid();
const HEX = member.toHexString();

function fixtures(): Fixtures {
  const own = (extra: Doc = {}) => ({ _id: oid(), user_id: member, ...extra });
  const theirs = (extra: Doc = {}) => ({
    _id: oid(),
    user_id: other,
    ...extra,
  });
  return {
    users: [
      {
        _id: member,
        email: 'member@example.test',
        mobile: '+66800000001',
        locale: 'th',
        mycashback_linked_ids: [linkedMcb],
        wallet_balance: new BSON.Int32(4242),
      },
      { _id: other, email: 'other@example.test' },
    ],
    usermycashbacks: [
      { _id: linkedMcb, buyerToken: 'tok-linked' },
      { _id: unlinkedMcb, buyerToken: 'tok-unlinked' },
    ],
    withdrawmethods: [own({ account_no: '0012345678' }), theirs()],
    withdraws: [
      own({ status: 'pending', amount: 150.25 }),
      own({ status: 'paid' }),
      theirs({ status: 'pending' }),
      // The same member as a 24-hex string is a different value to the
      // PDPA filter, which queries the ObjectId.
      { _id: oid(), user_id: HEX, status: 'pending' },
    ],
    favoriteoffers: [own(), theirs()],
    missionorders: [own(), theirs()],
    points: [own({ point: new BSON.Int32(5) }), own({ point: 2.5 }), theirs()],
    socialrewards: [own(), theirs()],
    deeplinks: [own(), theirs()],
    affiliate_mint_reservations: [own(), theirs()],
    gogosense_activation_events: [
      { _id: oid(), user_id: HEX, source: 'shop_detail_manual' },
      { _id: oid(), user_id: HEX, source: 'gogosense_detection' },
      { _id: oid(), user_id: member, source: 'shop_detail_manual' },
      {
        _id: oid(),
        user_id: other.toHexString(),
        source: 'shop_detail_manual',
      },
    ],
    gogosense_user_settings: [
      { _id: oid(), user_id: HEX },
      { _id: oid(), user_id: other.toHexString() },
    ],
    terms_acceptances: [own(), theirs()],
    terms_decisions: [own(), theirs()],
    memberships: [own(), theirs()],
    gogopass_enrollment_permits: [own(), theirs()],
    spend_wallets: [own(), theirs()],
    spend_categories: [own(), theirs()],
    spend_txs: [own(), own(), theirs()],
    commerce_orders: [
      { _id: oid(), user_id: HEX, total_amount: 990 },
      { _id: oid(), user_id: member },
      { _id: oid(), user_id: other.toHexString() },
    ],
    support_threads: [
      { _id: memberThread, gogocash_user_id: member, channel: 'line' },
      { _id: inAppThread, channel: 'in_app', channel_user_id: HEX },
      { _id: otherThread, gogocash_user_id: other, channel: 'line' },
      { _id: oid(), channel: 'line', channel_user_id: HEX },
    ],
    support_messages: [
      { _id: oid(), thread_id: memberThread, body: 'hello' },
      { _id: oid(), thread_id: inAppThread, body: 'in app' },
      { _id: oid(), thread_id: otherThread, body: 'not theirs' },
    ],
    play_integrity_challenges: [own(), theirs()],
    play_integrity_verdicts: [own(), theirs()],
    daily_checkins: [own(), own(), theirs()],
    withdraw_fee_coupons: [
      { _id: oid(), assigned_user_id: member, source: 'daily_checkin' },
      { _id: oid(), assigned_user_id: member, source: 'admin' },
      { _id: oid(), assigned_user_id: other, source: 'daily_checkin' },
    ],
    campaign_inbox_items: [own(), theirs()],
    campaign_inbox_cursors: [own(), theirs()],
    saved_items: [
      own({ kind: 'shop', ref: '101' }),
      own({ kind: 'product', ref: 'earbuds' }),
      theirs({ kind: 'shop', ref: '101' }),
    ],
    conversions: [
      own({ conversion_status: 'pending' }),
      own({ conversion_status: 'approved' }),
      { _id: oid(), aff_sub1: `user_id:${HEX}`, conversion_status: 'rejected' },
      { _id: oid(), aff_sub1: `user_id:${other.toHexString()}` },
      theirs(),
    ],
    quest_task_progress: [
      { _id: oid(), beneficiary_user_id: member },
      { _id: oid(), beneficiary_user_id: other, referee_user_id: member },
      { _id: oid(), beneficiary_user_id: other },
    ],
    walletadjustments: [own(), theirs()],
    gogopass_billing_events: [own(), theirs()],
    referralpayouts: [
      { _id: oid(), referrer_id: member, referee_id: other },
      { _id: oid(), referrer_id: other, referee_id: member },
      { _id: oid(), referrer_id: other, referee_id: oid() },
    ],
  };
}

const EXPECTED_COUNTS: Record<SectionName, number> = {
  users: 1,
  usermycashbacks: 1,
  withdrawmethods: 1,
  withdraws: 2,
  favoriteoffers: 1,
  missionorders: 1,
  points: 2,
  socialrewards: 1,
  deeplinks: 1,
  affiliate_mint_reservations: 1,
  'gogosense_activation_events:manual': 1,
  gogosense_user_settings: 1,
  terms_acceptances: 1,
  terms_decisions: 1,
  memberships: 1,
  gogopass_enrollment_permits: 1,
  spend_wallets: 1,
  spend_categories: 1,
  spend_txs: 2,
  commerce_orders: 1,
  support_threads: 2,
  support_messages: 2,
  play_integrity_challenges: 1,
  play_integrity_verdicts: 1,
  daily_checkins: 2,
  'withdraw_fee_coupons:daily_checkin': 1,
  campaign_inbox_items: 1,
  campaign_inbox_cursors: 1,
  saved_items: 2,
  conversions: 3,
  quest_task_progress: 2,
  walletadjustments: 1,
  gogopass_billing_events: 1,
  referralpayouts: 2,
};

function counts(sections: ReadonlyMap<SectionName, Uint8Array[]>) {
  return Object.fromEntries(
    [...sections].map(([name, rows]) => [name, rows.length]),
  );
}

describe('gatherForUserRaw (#3011, Mongo side)', () => {
  it('gathers every section for a member, as raw BSON sorted by _id', async () => {
    const { src } = fakeSource(fixtures());
    const result = await gatherForUserRaw(src, HEX);

    expect(result.user_present).toBe(true);
    expect(result.backend).toBe('mongo');
    expect(counts(result.sections)).toEqual(EXPECTED_COUNTS);
    for (const rows of result.sections.values()) {
      const ids = rows.map((row) => {
        expect(row).toBeInstanceOf(Uint8Array);
        return (BSON.deserialize(row)._id as Types.ObjectId).toHexString();
      });
      expect(ids).toEqual([...ids].sort());
    }
  });

  it('keeps an Int32 an Int32 in the bytes', async () => {
    const { src } = fakeSource(fixtures());
    const result = await gatherForUserRaw(src, HEX);
    const [first] = result.sections.get('points');
    const doc = BSON.deserialize(first, { promoteValues: false });
    expect((doc.point as { _bsontype?: string })._bsontype).toBe('Int32');
    const [user] = result.sections.get('users');
    expect(
      (
        BSON.deserialize(user, { promoteValues: false }).wallet_balance as {
          _bsontype?: string;
        }
      )._bsontype,
    ).toBe('Int32');
  });

  it('includes every required extra section', async () => {
    const { src } = fakeSource(fixtures());
    const result = await gatherForUserRaw(src, HEX);
    expect(REQUIRED_EXTRA_SECTIONS).toEqual([
      'users',
      'conversions',
      'points',
      'withdraws',
      'quest_task_progress',
      'walletadjustments',
      'gogopass_billing_events',
      'referralpayouts',
    ]);
    for (const name of REQUIRED_EXTRA_SECTIONS) {
      expect(result.sections.has(name)).toBe(true);
      expect(result.sections.get(name).length).toBeGreaterThan(0);
    }
    // Pending withdrawals are in, all statuses of conversions are in, and a
    // legacy conversion attributed only through aff_sub1 is in.
    const statuses = result.sections
      .get('conversions')
      .map((row) => BSON.deserialize(row).conversion_status);
    expect(statuses).toEqual(['pending', 'approved', 'rejected']);
    expect(
      result.sections
        .get('withdraws')
        .map((row) => BSON.deserialize(row).status),
    ).toEqual(['pending', 'paid']);
  });

  it('returns user_present:false and empty sections for a missing member, without throwing', async () => {
    const { src, calls } = fakeSource(fixtures());
    const result = await gatherForUserRaw(src, oid().toHexString());

    expect(result.user_present).toBe(false);
    expect([...result.sections.keys()]).toEqual(
      RAW_GATHER_SECTIONS.map((section) => section.name),
    );
    for (const rows of result.sections.values()) expect(rows).toEqual([]);
    expect(calls.map((call) => call.collection)).toEqual(['users']);
  });

  it.each([
    ['an empty string', ''],
    ['a short hex string', 'abc123'],
    ['a 12-character string', 'aaaaaaaaaaaa'],
    ['an operator object', { $ne: null }],
    ['undefined', undefined],
  ])('rejects %s as a user id before reading anything', async (_label, id) => {
    const { src, calls } = fakeSource(fixtures());
    await expect(gatherForUserRaw(src, id as never)).rejects.toMatchObject({
      code: 'INVALID_USER_ID',
    });
    expect(calls).toEqual([]);
  });

  it('accepts an ObjectId or an uppercase hex id as the same member', async () => {
    expect(HEX.toUpperCase()).not.toBe(HEX);
    const { src } = fakeSource(fixtures());
    const byOid = await gatherForUserRaw(src, member);
    const upper = fakeSource(fixtures());
    const byUpper = await gatherForUserRaw(upper.src, HEX.toUpperCase());
    expect(counts(byOid.sections)).toEqual(EXPECTED_COUNTS);
    expect(counts(byUpper.sections)).toEqual(EXPECTED_COUNTS);

    // The string-typed fields are queried with the canonical lowercase hex.
    const filterOn = (collection: string) =>
      upper.calls.find((call) => call.collection === collection)?.filter;
    expect(filterOn('commerce_orders')).toEqual({ user_id: HEX });
    expect(filterOn('gogosense_user_settings')).toEqual({ user_id: HEX });
    expect(filterOn('gogosense_activation_events')).toMatchObject({
      user_id: HEX,
    });
    expect(filterOn('support_threads')).toEqual({
      $or: [
        { gogocash_user_id: member },
        { channel: 'in_app', channel_user_id: HEX },
      ],
    });
  });

  it('keeps the member id out of a result that is serialized or logged directly', async () => {
    const { src } = fakeSource(fixtures());
    const result = await gatherForUserRaw(src, HEX);

    expect(result.user_id).toBe(HEX);
    expect(Object.keys(result)).not.toContain('user_id');
    expect(JSON.stringify(result)).not.toContain(HEX);
    expect(inspect(result, { depth: 0 })).not.toContain(HEX);
    expect({ ...result }).not.toHaveProperty('user_id');
  });

  describe('side effects', () => {
    it('only ever calls find, raw and sorted by _id', async () => {
      const { src, calls } = fakeSource(fixtures());
      await gatherForUserRaw(src, HEX);

      expect(calls.length).toBeGreaterThan(RAW_GATHER_SECTIONS.length - 3);
      expect([...new Set(calls.map((call) => call.method))]).toEqual(['find']);
      for (const call of calls) {
        expect(call.options).toEqual({ raw: true, sort: { _id: 1 } });
      }
    });

    it('runs on a facade with no write members', () => {
      const collection = readOnlySource(
        {
          collection: () => ({ insertOne: jest.fn(), deleteMany: jest.fn() }),
        } as unknown as mongoose.mongo.Db,
        { maxTimeMS: 1_000 },
      ).collection('users');
      expect(Object.keys(collection).sort()).toEqual([
        'aggregate',
        'countDocuments',
        'find',
      ]);
    });

    it('does not import the export service', () => {
      const text = source('migration/parity/gather-for-user-raw.ts');
      expect(text).not.toMatch(/from\s+['"][^'"]*pdpa-export/);
      expect(text).not.toMatch(/(?:require|import)\(\s*['"][^'"]*pdpa-export/);
      // Comments may name it to explain why it is avoided; code may not.
      const code = text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code).not.toMatch(/pdpa-export|requestDataExport|PdpaExport/);
    });

    it('never loads the export service or calls requestDataExport', async () => {
      const requestDataExport = jest.fn();
      const exportLoaded = jest.fn();
      const gatherServiceLoaded = jest.fn();
      await jest.isolateModulesAsync(async () => {
        jest.doMock('src/pdpa/pdpa-export.service', () => {
          exportLoaded();
          return {
            PdpaExportService: class {
              requestDataExport = requestDataExport;
            },
          };
        });
        jest.doMock('src/pdpa/pdpa-gather.service', () => {
          gatherServiceLoaded();
          return { PdpaGatherService: class {} };
        });
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModulesAsync() needs require
        const isolated = require('./gather-for-user-raw') as {
          gatherForUserRaw: typeof gatherForUserRaw;
        };
        const { src } = fakeSource(fixtures());
        await isolated.gatherForUserRaw(src, HEX);
      });
      expect(exportLoaded).not.toHaveBeenCalled();
      expect(gatherServiceLoaded).not.toHaveBeenCalled();
      expect(requestDataExport).not.toHaveBeenCalled();
    });
  });

  it('opens exactly the collection each section is named after', () => {
    for (const section of RAW_GATHER_SECTIONS) {
      const opened: string[] = [];
      section.open({
        collection: (name: string) => {
          opened.push(name);
          return {} as ReadOnlyCollection;
        },
      });
      expect({ section: section.name, opened }).toEqual({
        section: section.name,
        opened: [section.name.split(':')[0]],
      });
    }
  });

  describe('PDPA coverage sweep (pdpa-gather.service.ts)', () => {
    const pdpa = source('pdpa/pdpa-gather.service.ts');
    const sectionNames = new Set(
      RAW_GATHER_SECTIONS.map((section) => section.name),
    );

    it('has a section for every @InjectModel in the PDPA gather, and no stale entry', () => {
      const models = [...pdpa.matchAll(/@InjectModel\((\w+)\.name\)/g)].map(
        (match) => match[1],
      );
      expect(models.length).toBeGreaterThanOrEqual(20);
      for (const model of models) {
        const sections = PDPA_MODEL_SECTIONS[model];
        expect({ model, sections }).toEqual({
          model,
          sections: expect.arrayContaining([expect.any(String)]),
        });
        for (const name of sections) expect(sectionNames).toContain(name);
      }
      expect(Object.keys(PDPA_MODEL_SECTIONS).sort()).toEqual(
        [...models].sort(),
      );
    });

    it('has a section for every delegated ?.gatherForUser( service, and no stale entry', () => {
      const delegates = [
        ...pdpa.matchAll(/this\.(\w+)\?\.gatherForUser\(/g),
      ].map((match) => match[1]);
      expect(delegates.length).toBeGreaterThanOrEqual(4);
      for (const delegate of delegates) {
        const sections = PDPA_DELEGATE_SECTIONS[delegate];
        expect({ delegate, sections }).toEqual({
          delegate,
          sections: expect.arrayContaining([expect.any(String)]),
        });
        for (const name of sections) expect(sectionNames).toContain(name);
      }
      expect(Object.keys(PDPA_DELEGATE_SECTIONS).sort()).toEqual(
        [...delegates].sort(),
      );
    });
  });

  describe('filters mirror the PDPA gather', () => {
    const linked = oid();
    const thread = oid();
    const context = {
      hex: HEX,
      oid: member,
      linkedMyCashbackIds: [linked],
      supportThreadIds: [thread],
    };
    const filterOf = (name: SectionName) => {
      const section = RAW_GATHER_SECTIONS.find((entry) => entry.name === name);
      if (!section) throw new Error(`no section ${name}`);
      return section.filter(context) as Doc;
    };

    it('matches string vs ObjectId user_id per model, as pdpa-gather.service.ts queries it', () => {
      const pdpa = source('pdpa/pdpa-gather.service.ts');
      const propertyToModel = new Map(
        [
          ...pdpa.matchAll(
            /@InjectModel\((\w+)\.name\)\s*private readonly (\w+):/g,
          ),
        ].map((match) => [match[2], match[1]]),
      );
      let checked = 0;
      for (const [property, model] of propertyToModel) {
        const reads = [
          ...pdpa.matchAll(
            new RegExp(
              `this\\.${property}\\s*\\.(?:find|findOne)\\(([\\s\\S]*?)\\)\\s*\\.lean\\(\\)`,
              'g',
            ),
          ),
        ];
        for (const [, filterText] of reads) {
          const userId = /user_id:\s*(oid|userId)\b/.exec(filterText);
          if (!userId) continue;
          const [section] = PDPA_MODEL_SECTIONS[model];
          const value = filterOf(section).user_id;
          if (userId[1] === 'oid') {
            expect({ model, objectId: isOid(value) }).toEqual({
              model,
              objectId: true,
            });
            expect((value as Types.ObjectId).toHexString()).toBe(HEX);
          } else {
            expect({ model, value }).toEqual({ model, value: HEX });
          }
          checked += 1;
        }
      }
      // 18 user_id reads; users and usermycashbacks are pinned below.
      expect(checked).toBe(18);
    });

    it('reads the user by ObjectId _id and MyCashback through mycashback_linked_ids only', () => {
      const pdpa = flat('pdpa/pdpa-gather.service.ts');
      expect(pdpa).toContain(
        'this.userModel .findOne({ _id: new Types.ObjectId(userId) })',
      );
      expect(pdpa).toContain('.find({ _id: { $in: linkedIds } })');
      expect(filterOf('users')).toEqual({ _id: member });
      expect(filterOf('usermycashbacks')).toEqual({ _id: { $in: [linked] } });
      expect(
        RAW_GATHER_SECTIONS.find(
          (entry) => entry.name === 'usermycashbacks',
        ).filter({ ...context, linkedMyCashbackIds: [] }),
      ).toBeNull();
    });

    it('mirrors the manual-activation source and the daily-checkin coupon source', () => {
      expect(flat('pdpa/pdpa-gather.service.ts')).toContain(
        'user_id: userId, source: MANUAL_OFFER_ACTIVATION_SOURCE,',
      );
      expect(
        flat('gototrack/schemas/gototrack-activation-event.schema.ts'),
      ).toContain("MANUAL_OFFER_ACTIVATION_SOURCE = 'shop_detail_manual'");
      expect(filterOf('gogosense_activation_events:manual')).toEqual({
        user_id: HEX,
        source: 'shop_detail_manual',
      });

      expect(
        flat('daily-checkin/daily-checkin-member-data.service.ts'),
      ).toContain(
        '.find({ assigned_user_id: oid, source: DAILY_CHECKIN_COUPON_SOURCE })',
      );
      expect(flat('withdraw/daily-checkin-coupon-issuer.ts')).toContain(
        "DAILY_CHECKIN_COUPON_SOURCE: WithdrawFeeCouponSource = 'daily_checkin';",
      );
      expect(filterOf('withdraw_fee_coupons:daily_checkin')).toEqual({
        assigned_user_id: member,
        source: 'daily_checkin',
      });
    });

    it('mirrors the delegated member-data services', () => {
      const support = flat('support-inbox/support-inbox.service.ts');
      expect(support).toContain(
        "$or: [ { gogocash_user_id: userId }, { channel: 'in_app', channel_user_id: userId.toHexString() }, ],",
      );
      expect(support).toContain('.find(memberThreadFilter(oid))');
      expect(support).toContain('.find({ thread_id: { $in: ids } })');
      expect(filterOf('support_threads')).toEqual({
        $or: [
          { gogocash_user_id: member },
          { channel: 'in_app', channel_user_id: HEX },
        ],
      });
      expect(filterOf('support_messages')).toEqual({
        thread_id: { $in: [thread] },
      });

      const integrity = flat(
        'play-integrity/play-integrity-member-data.service.ts',
      );
      expect(integrity).toContain('this.challengeModel.find({ user_id: oid })');
      expect(integrity).toContain('this.verdictModel.find({ user_id: oid })');
      const checkin = flat(
        'daily-checkin/daily-checkin-member-data.service.ts',
      );
      expect(checkin).toContain('this.checkinModel.find({ user_id: oid })');
      const inbox = flat(
        'notification-campaign/campaign-inbox-member-data.service.ts',
      );
      expect(inbox).toContain('.find({ user_id: oid })');
      expect(inbox).toContain('.findOne({ user_id: oid })');
      const saved = flat('saved/saved-items-member-data.service.ts');
      expect(saved).toContain('this.savedModel .find({ user_id: oid })');
      for (const name of [
        'play_integrity_challenges',
        'play_integrity_verdicts',
        'daily_checkins',
        'campaign_inbox_items',
        'campaign_inbox_cursors',
        'saved_items',
      ] as const) {
        expect(filterOf(name)).toEqual({ user_id: member });
      }
    });

    it('scopes conversions by user_id or aff_sub1, like conversion-user-id.util.ts', () => {
      expect(flat('withdraw/conversion-user-id.util.ts')).toContain(
        'return { $or: [{ user_id: oid }, { aff_sub1: affSub1ForUserId(oid) }], };',
      );
      expect(filterOf('conversions')).toEqual({
        $or: [{ user_id: member }, { aff_sub1: `user_id:${HEX}` }],
      });
    });
  });

  describe('describeRawGather', () => {
    it('reports an HMAC user, the backend and section counts only', async () => {
      const { src } = fakeSource(fixtures());
      const result = await gatherForUserRaw(src, HEX);
      const description = describeRawGather(result, KEY);

      expect(Object.keys(description).sort()).toEqual([
        'backend',
        'sections',
        'user',
      ]);
      expect(description.user).toBe(hmacId(KEY, member));
      expect(description.backend).toBe('mongo');
      expect(description.sections).toEqual(
        Object.entries(EXPECTED_COUNTS).map(([name, count]) => ({
          name,
          count,
        })),
      );

      const text = JSON.stringify(description);
      expect(text).not.toMatch(/(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/i);
      expect(text).not.toMatch(/[^\s"@]+@[^\s"@]+\.[^\s"@]+/);
      for (const value of [
        '+66800000001',
        '0012345678',
        'tok-linked',
        'hello',
        '150.25',
        '4242',
      ]) {
        expect(text).not.toContain(value);
      }
    });
  });

  describe('backend selector', () => {
    it('returns the Mongo gatherer for mongo', async () => {
      const { src } = fakeSource(fixtures());
      const gather = selectRawGatherer('mongo', { mongo: src });
      expect((await gather(HEX)).user_present).toBe(true);
    });

    it('throws PARITY_BACKEND_NOT_IMPLEMENTED for postgres without an injected gatherer (decision 17)', () => {
      const { src } = fakeSource(fixtures());
      let error: unknown;
      try {
        selectRawGatherer('postgres', { mongo: src });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(RawGatherError);
      expect(error).toMatchObject({ code: 'PARITY_BACKEND_NOT_IMPLEMENTED' });
      expect(String(error)).toContain('migration-compare');
    });

    it('uses an injected postgres gatherer when provided', async () => {
      const gather = selectRawGatherer('postgres', {
        postgres: async (userId) => {
          const hex =
            typeof userId === 'string'
              ? userId
              : (userId as { toHexString: () => string }).toHexString();
          const result = {
            backend: 'postgres' as const,
            user_present: false,
            sections: new Map(),
          };
          return Object.defineProperty(result, 'user_id', {
            value: hex,
            enumerable: false,
          }) as never;
        },
      });
      expect((await gather(HEX)).backend).toBe('postgres');
    });

    it('refuses an unknown backend and a mongo selection without a source', () => {
      expect(() => selectRawGatherer('mysql' as never, {})).toThrow(
        RawGatherError,
      );
      expect(() => selectRawGatherer('mongo', {})).toThrow(RawGatherError);
    });
  });
});
