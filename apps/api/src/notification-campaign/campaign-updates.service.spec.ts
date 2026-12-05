import { Types } from 'mongoose';

import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';
import { CampaignUpdatesService } from './campaign-updates.service';
import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';

const DAY = 24 * 60 * 60_000;

type Row = Record<string, unknown>;

/** Just enough of Mongo's filter language for the queries under test. */
function matches(doc: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') {
      return (cond as Row[]).some((branch) => matches(doc, branch));
    }
    const value = doc[key];
    if (
      cond &&
      typeof cond === 'object' &&
      !(cond instanceof Date) &&
      !(cond instanceof Types.ObjectId)
    ) {
      return Object.entries(cond as Row).every(([op, operand]) => {
        const cmp = compare(value, operand);
        if (op === '$lt') return cmp < 0;
        if (op === '$gt') return cmp > 0;
        if (op === '$lte') return cmp <= 0;
        if (op === '$gte') return cmp >= 0;
        if (op === '$in') {
          return (operand as unknown[]).some(
            (item) => compare(value, item) === 0,
          );
        }
        throw new Error(`unsupported operator ${op}`);
      });
    }
    return compare(value, cond) === 0;
  });
}

function compare(a: unknown, b: unknown): number {
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortDesc(rows: Row[]): Row[] {
  return [...rows].sort((x, y) => {
    const byTime = compare(y.created_at, x.created_at);
    return byTime !== 0 ? byTime : compare(y._id, x._id);
  });
}

function harness(
  options: {
    campaigns?: Row[];
    items?: Row[];
    cursor?: Date | null;
    userLocale?: string;
    indexError?: Error;
  } = {},
) {
  const items: Row[] = [...(options.items ?? [])];
  let cursor: Date | null = options.cursor ?? null;
  const cursorUpdates: Row[] = [];

  const itemModel = {
    createIndexes: jest.fn(() =>
      options.indexError
        ? Promise.reject(options.indexError)
        : Promise.resolve([]),
    ),
    find: jest.fn((filter: Row) => ({
      sort: () => ({
        limit: (n: number) => ({
          lean: () =>
            Promise.resolve(
              sortDesc(items.filter((row) => matches(row, filter))).slice(0, n),
            ),
        }),
      }),
    })),
    findOne: jest.fn((filter: Row) => ({
      lean: () =>
        Promise.resolve(items.find((row) => matches(row, filter)) ?? null),
    })),
    bulkWrite: jest.fn(
      (
        ops: Array<{
          updateOne: { filter: Row; update: { $setOnInsert: Row } };
        }>,
      ) => {
        let upsertedCount = 0;
        for (const op of ops) {
          if (items.some((row) => matches(row, op.updateOne.filter))) continue;
          items.push({
            _id: new Types.ObjectId(),
            ...op.updateOne.update.$setOnInsert,
          });
          upsertedCount += 1;
        }
        return Promise.resolve({ upsertedCount });
      },
    ),
  };

  const cursorModel = {
    createIndexes: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(() => ({
      select: () => ({
        lean: () =>
          Promise.resolve(cursor ? { read_through_at: cursor } : null),
      }),
    })),
    updateOne: jest.fn((_filter: Row, update: Row) => {
      cursorUpdates.push(update);
      const next = (update.$max as { read_through_at: Date }).read_through_at;
      if (!cursor || next > cursor) cursor = next;
      return Promise.resolve({ acknowledged: true });
    }),
  };

  const campaignModel = {
    find: jest.fn((filter: { _id: { $in: unknown[] } }) => ({
      select: () => ({
        lean: () =>
          Promise.resolve(
            (options.campaigns ?? []).filter((row) =>
              filter._id.$in.some((id) => String(id) === String(row._id)),
            ),
          ),
      }),
    })),
  };

  const userModel = {
    findById: jest.fn(() => ({
      select: () => ({
        lean: () => Promise.resolve({ locale: options.userLocale }),
      }),
    })),
  };

  const service = new CampaignUpdatesService(
    new MongoNotificationCampaignAdapter(campaignModel as never),
    new MongoCampaignInboxItemAdapter(itemModel as never),
    new MongoCampaignInboxCursorAdapter(cursorModel as never),
    new MongoCampaignMemberReadAdapter(userModel as never),
  );

  return {
    service,
    items,
    itemModel,
    cursorModel,
    cursorUpdates,
    readCursor: () => cursor,
  };
}

const MEMBER_A = new Types.ObjectId();
const MEMBER_B = new Types.ObjectId();

function campaign(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    status: 'sent',
    channels: ['inbox'],
    category: 'service',
    copy: {
      en: { title: 'EN title', body: 'EN body' },
      th: { title: 'TH title', body: 'TH body' },
    },
    ...overrides,
  };
}

function item(user: Types.ObjectId, c: Row, at: Date): Row {
  return {
    _id: new Types.ObjectId(),
    user_id: user,
    campaign_id: c._id,
    created_at: at,
  };
}

async function expectCode(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({
    status,
    response: expect.objectContaining({ statusCode: status, code }),
  });
}

describe('CampaignUpdatesService.deliver', () => {
  it('writes one row per member and nothing more on a replay', async () => {
    const h = harness();
    const campaignId = new Types.ObjectId();

    await expect(
      h.service.deliver(campaignId, [MEMBER_A, MEMBER_B]),
    ).resolves.toBe(2);
    await expect(
      h.service.deliver(campaignId, [MEMBER_A, MEMBER_B]),
    ).resolves.toBe(0);

    expect(h.items).toHaveLength(2);
    expect(h.itemModel.createIndexes).toHaveBeenCalledTimes(1);
    const op = h.itemModel.bulkWrite.mock.calls[0][0][0] as unknown as {
      updateOne: { filter: Row; upsert: boolean };
    };
    expect(op.updateOne.filter).toEqual({
      campaign_id: campaignId,
      user_id: MEMBER_A,
    });
    expect(op.updateOne.upsert).toBe(true);
  });

  it('fails closed and writes nothing when the unique index cannot be built', async () => {
    const h = harness({ indexError: new Error('index build failed') });

    await expect(
      h.service.deliver(new Types.ObjectId(), [MEMBER_A]),
    ).rejects.toThrow('index build failed');
    expect(h.itemModel.bulkWrite).not.toHaveBeenCalled();
  });

  it('treats a duplicate-key race as already delivered', async () => {
    const h = harness();
    h.itemModel.bulkWrite.mockRejectedValueOnce(
      Object.assign(new Error('dup'), {
        code: 11000,
        writeErrors: [{ code: 11000 }],
        result: { upsertedCount: 0 },
      }),
    );

    await expect(
      h.service.deliver(new Types.ObjectId(), [MEMBER_A]),
    ).resolves.toBe(0);
  });
});

describe('CampaignUpdatesService.list', () => {
  const now = Date.now();

  it("returns only the caller's own items, newest first, with server-side copy", async () => {
    const older = campaign();
    const newer = campaign();
    const onlyB = campaign();
    const h = harness({
      campaigns: [older, newer, onlyB],
      items: [
        item(MEMBER_A, older, new Date(now - 2 * DAY)),
        item(MEMBER_A, newer, new Date(now - DAY)),
        item(MEMBER_B, onlyB, new Date(now - DAY / 2)),
      ],
    });

    const page = await h.service.list(String(MEMBER_A), { locale: 'th' });

    expect(page.items.map((row) => row.id)).toEqual([
      String(newer._id),
      String(older._id),
    ]);
    expect(page.items[0]).toMatchObject({ title: 'TH title', unread: true });
    expect(page.next_cursor).toBeNull();
  });

  it('hides retracted, cancelled and long-expired updates but dims a recent expiry', async () => {
    const retracted = campaign({ retracted_at: new Date(now - DAY) });
    const cancelled = campaign({ status: 'cancelled' });
    const longExpired = campaign({ expires_at: new Date(now - 8 * DAY) });
    const recentExpired = campaign({ expires_at: new Date(now - DAY) });
    const h = harness({
      campaigns: [retracted, cancelled, longExpired, recentExpired],
      items: [retracted, cancelled, longExpired, recentExpired].map((c, i) =>
        item(MEMBER_A, c, new Date(now - (i + 1) * 60_000)),
      ),
    });

    const page = await h.service.list(String(MEMBER_A), {});

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: String(recentExpired._id),
      state: 'expired',
      cta: null,
    });
  });

  it('pages with an opaque cursor', async () => {
    const campaigns = [campaign(), campaign(), campaign()];
    const h = harness({
      campaigns,
      items: campaigns.map((c, i) =>
        item(MEMBER_A, c, new Date(now - (i + 1) * DAY)),
      ),
    });

    const first = await h.service.list(String(MEMBER_A), { limit: 2 });
    expect(first.items.map((row) => row.id)).toEqual([
      String(campaigns[0]._id),
      String(campaigns[1]._id),
    ]);
    expect(first.next_cursor).toEqual(expect.any(String));

    const second = await h.service.list(String(MEMBER_A), {
      limit: 2,
      cursor: first.next_cursor!,
    });
    expect(second.items.map((row) => row.id)).toEqual([
      String(campaigns[2]._id),
    ]);
    expect(second.next_cursor).toBeNull();
  });

  it('400s INVALID_CURSOR for a forged cursor', async () => {
    const h = harness();
    await expectCode(
      h.service.list(String(MEMBER_A), { cursor: 'not-a-cursor' }),
      400,
      'INVALID_CURSOR',
    );
  });

  it("falls back to the member's stored locale when none is sent", async () => {
    const c = campaign();
    const h = harness({
      campaigns: [c],
      items: [item(MEMBER_A, c, new Date(now - DAY))],
      userLocale: 'th',
    });

    const page = await h.service.list(String(MEMBER_A), {});
    expect(page.items[0].title).toBe('TH title');
  });

  it('answers an unparseable subject with an empty page', async () => {
    const h = harness();
    await expect(h.service.list('not-an-object-id', {})).resolves.toEqual({
      items: [],
      next_cursor: null,
    });
    expect(h.itemModel.find).not.toHaveBeenCalled();
  });
});

describe('CampaignUpdatesService.getOne', () => {
  it("404s another member's update — a recipient row is required", async () => {
    const c = campaign();
    const h = harness({
      campaigns: [c],
      items: [item(MEMBER_B, c, new Date())],
    });

    await expectCode(
      h.service.getOne(String(MEMBER_A), String(c._id), {}),
      404,
      'UPDATE_NOT_FOUND',
    );
  });

  it('404s a retracted update even for its recipient', async () => {
    const c = campaign({ retracted_at: new Date() });
    const h = harness({
      campaigns: [c],
      items: [item(MEMBER_A, c, new Date())],
    });

    await expectCode(
      h.service.getOne(String(MEMBER_A), String(c._id), {}),
      404,
      'UPDATE_NOT_FOUND',
    );
  });

  it('404s a malformed id without querying', async () => {
    const h = harness();
    await expectCode(
      h.service.getOne(String(MEMBER_A), '../../etc', {}),
      404,
      'UPDATE_NOT_FOUND',
    );
    expect(h.itemModel.findOne).not.toHaveBeenCalled();
  });

  it('returns the recipient their own item', async () => {
    const c = campaign();
    const h = harness({
      campaigns: [c],
      items: [item(MEMBER_A, c, new Date())],
    });

    await expect(
      h.service.getOne(String(MEMBER_A), String(c._id), { locale: 'en' }),
    ).resolves.toMatchObject({ id: String(c._id), title: 'EN title' });
  });
});

describe('CampaignUpdatesService.summary and markRead', () => {
  const now = Date.now();

  it('counts only visible unread items after the read cursor', async () => {
    const read = campaign();
    const unread = campaign();
    const hidden = campaign({ retracted_at: new Date() });
    const h = harness({
      campaigns: [read, unread, hidden],
      items: [
        item(MEMBER_A, read, new Date(now - 3 * DAY)),
        item(MEMBER_A, unread, new Date(now - DAY)),
        item(MEMBER_A, hidden, new Date(now - DAY / 2)),
      ],
      cursor: new Date(now - 2 * DAY),
    });

    await expect(
      h.service.summary(String(MEMBER_A), { locale: 'en' }),
    ).resolves.toEqual({
      unread_count: 1,
      has_more_unread: false,
      latest: {
        id: String(unread._id),
        title: 'EN title',
        sent_at: new Date(now - DAY).toISOString(),
      },
    });
  });

  it('moves the read cursor forward only, and never past now', async () => {
    const h = harness({ cursor: new Date(now - DAY) });

    await h.service.markRead(
      String(MEMBER_A),
      new Date(now - 2 * DAY).toISOString(),
    );
    expect(h.readCursor()?.getTime()).toBe(now - DAY);
    expect(h.cursorUpdates[0]).toMatchObject({
      $max: { read_through_at: new Date(now - 2 * DAY) },
    });

    await h.service.markRead(
      String(MEMBER_A),
      new Date(now + 365 * DAY).toISOString(),
    );
    expect(h.readCursor()!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(h.cursorModel.updateOne).toHaveBeenLastCalledWith(
      { user_id: MEMBER_A },
      expect.anything(),
      { upsert: true },
    );
  });
});
