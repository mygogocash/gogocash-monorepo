import {
  ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_MAX,
  ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
} from '@gogocash/contracts';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { MEMBER_MERGE_COLLECTION_INVENTORY } from '../admin/member-merge/member-merge-collection-inventory';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { captureEveryLog } from '../test-support/capture-every-log';

import { SupportMemberNoteSchema } from './schemas/support-member-note.schema';
import { SupportSavedReplySchema } from './schemas/support-saved-reply.schema';
import { SUPPORT_MEMBER_NOTE_INDEXES } from './support-inbox-indexes';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #4273 slice 2 (BE-08, page 12): notes for admins about a member and the
 * team's saved replies. In-memory fakes stand in for Mongo so every rule runs
 * through the real service; the last block casts the service's own writes
 * through the real Mongoose schemas, which drop any path they do not declare.
 */

type Row = Record<string, unknown>;

const oid = () => new Types.ObjectId();
const ADMIN = { id: 'admin-1', label: 'support@gogocash.co' };
const OTHER_ADMIN = { id: 'admin-2', label: 'lead@gogocash.co' };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return left != null && right != null && String(left) === String(right);
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  // As MongoDB: `null` matches a missing field.
  if (right === null) return left === null || left === undefined;
  return left === right;
}

function isOperators(value: unknown): value is Row {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (!isOperators(condition)) return same(value, condition);
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$in') {
        return (arg as unknown[]).some((item) => same(value, item));
      }
      throw new Error(`fake: unsupported operator ${op}`);
    });
  });
}

function compare(left: unknown, right: unknown): number {
  const a = left instanceof Date ? left.getTime() : String(left);
  const b = right instanceof Date ? right.getTime() : String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A query that records how it was bounded, then answers from the store. */
class FakeQuery<T> implements PromiseLike<T> {
  sortSpec?: Record<string, 1 | -1>;
  limitN?: number;
  maxTime?: number;
  selected?: unknown;

  constructor(
    private readonly run: (query: FakeQuery<T>) => T,
    private readonly log: FakeQuery<unknown>[],
  ) {
    log.push(this as FakeQuery<unknown>);
  }

  sort(spec: Record<string, 1 | -1>) {
    this.sortSpec = spec;
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  maxTimeMS(ms: number) {
    this.maxTime = ms;
    return this;
  }
  select(spec: unknown) {
    this.selected = spec;
    return this;
  }
  lean() {
    return this;
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve()
      .then(() => this.run(this))
      .then(onFulfilled, onRejected);
  }
}

function fakeModel(store: Row[]) {
  const queries: FakeQuery<unknown>[] = [];
  const created: Row[] = [];
  let clock = Date.parse('2026-11-06T03:00:00.000Z');
  const tick = () => new Date((clock += 1000));
  const many = (filter: Row) => (query: FakeQuery<Row[]>) => {
    let rows = store.filter((row) => matches(row, filter));
    if (query.sortSpec) {
      const spec = Object.entries(query.sortSpec);
      rows = [...rows].sort((a, b) => {
        for (const [key, dir] of spec) {
          const order = compare(a[key], b[key]);
          if (order !== 0) return order * dir;
        }
        return 0;
      });
    }
    if (query.limitN !== undefined) rows = rows.slice(0, query.limitN);
    return rows.map((row) => ({ ...row }));
  };
  const model = {
    queries,
    created,
    collection: {
      createIndex: jest.fn(async (_keys: unknown, _options?: unknown) => 'ok'),
    },
    find: jest.fn((filter: Row = {}) => new FakeQuery(many(filter), queries)),
    findOne: jest.fn(
      (filter: Row = {}) =>
        new FakeQuery(() => {
          const row = store.find((item) => matches(item, filter));
          return row ? { ...row } : null;
        }, queries),
    ),
    // The merge-link loader reads `findById(id, projection, { lean })`.
    findById: jest.fn(
      (id: unknown, _projection?: unknown, _options?: unknown) =>
        new FakeQuery(() => {
          const row = store.find((item) => same(item._id, id));
          return row ? { ...row } : null;
        }, queries),
    ),
    countDocuments: jest.fn(
      (filter: Row = {}) =>
        new FakeQuery(
          () => store.filter((row) => matches(row, filter)).length,
          queries,
        ),
    ),
    create: jest.fn(async (doc: Row) => {
      created.push({ ...doc });
      const at = tick();
      const row: Row = { _id: oid(), ...doc, createdAt: at, updatedAt: at };
      store.push(row);
      return { ...row };
    }),
    findOneAndUpdate: jest.fn(
      (filter: Row, update: Row, _options?: Row) =>
        new FakeQuery(() => {
          const row = store.find((item) => matches(item, filter));
          if (!row) return null;
          Object.assign(row, (update.$set as Row) ?? {}, {
            updatedAt: tick(),
          });
          return { ...row };
        }, queries),
    ),
    deleteOne: jest.fn(async (filter: Row) => {
      const index = store.findIndex((row) => matches(row, filter));
      if (index < 0) return { deletedCount: 0 };
      store.splice(index, 1);
      return { deletedCount: 1 };
    }),
    deleteMany: jest.fn(async (filter: Row) => {
      const keep = store.filter((row) => !matches(row, filter));
      const deletedCount = store.length - keep.length;
      store.splice(0, store.length, ...keep);
      return { deletedCount };
    }),
  };
  return model;
}

function makeWorld() {
  const users: Row[] = [];
  const notes: Row[] = [];
  const replies: Row[] = [];
  const userModel = fakeModel(users);
  const noteModel = fakeModel(notes);
  const replyModel = fakeModel(replies);
  const service = new SupportInboxNotesService(
    new MongoSupportInboxNotesAdapter(noteModel as never, replyModel as never),
    new MongoSupportInboxMemberAdapter(userModel as never),
  );
  const seedUser = (over: Row = {}) => {
    const row: Row = { _id: oid(), ...over };
    users.push(row);
    return String(row._id);
  };
  const seedNote = (userId: string, over: Row = {}) => {
    const row: Row = {
      _id: oid(),
      user_id: new Types.ObjectId(userId),
      text: 'Asked about a missing Shopee order.',
      author_id: OTHER_ADMIN.id,
      author_label: OTHER_ADMIN.label,
      createdAt: new Date('2026-10-01T02:00:00.000Z'),
      updatedAt: new Date('2026-10-01T02:00:00.000Z'),
      ...over,
    };
    notes.push(row);
    return row;
  };
  const seedReply = (over: Row = {}) => {
    const row: Row = {
      _id: oid(),
      title: 'Withdrawal time',
      body: 'We are checking your withdrawal.',
      updated_by_admin_id: OTHER_ADMIN.id,
      updated_by_label: OTHER_ADMIN.label,
      createdAt: new Date('2026-10-01T02:00:00.000Z'),
      updatedAt: new Date('2026-10-01T02:00:00.000Z'),
      ...over,
    };
    replies.push(row);
    return row;
  };
  const th = seedUser({ market: 'TH' });
  const vn = seedUser({ market: 'VN' });
  // A pre-#1890 account with no market reads as the home market (TH).
  const legacy = seedUser({});
  return {
    service,
    users,
    notes,
    replies,
    userModel,
    noteModel,
    replyModel,
    seedNote,
    seedReply,
    th,
    vn,
    legacy,
  };
}

const world0 = () => makeWorld();

const memberNotFound = {
  status: 404,
  message: ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
};

describe('SupportInboxNotesService: notes for admins (#4273 slice 2)', () => {
  it('reads one member’s notes newest first, in the contract shape, and nobody else’s', async () => {
    const world = makeWorld();
    world.seedNote(world.th, {
      text: 'Older',
      createdAt: new Date('2026-10-01T02:00:00.000Z'),
    });
    const newer = world.seedNote(world.th, {
      text: 'Newer',
      createdAt: new Date('2026-10-02T02:00:00.000Z'),
    });
    world.seedNote(world.vn, { text: 'Another member' });

    const answer = await world.service.listMemberNotes(world.th, HQ_ACCESS);

    expect(answer.items.map((note: { text: string }) => note.text)).toEqual([
      'Newer',
      'Older',
    ]);
    expect(answer.items[0]).toEqual({
      id: String(newer._id),
      userId: world.th,
      text: 'Newer',
      createdAt: '2026-10-02T02:00:00.000Z',
      authorId: OTHER_ADMIN.id,
      authorLabel: OTHER_ADMIN.label,
    });
  });

  it('bounds the read: newest first on a unique tail, at most 200, with a time cap', async () => {
    const world = makeWorld();
    await world.service.listMemberNotes(world.th, HQ_ACCESS);
    const read = world.noteModel.queries[world.noteModel.queries.length - 1];
    expect(read?.sortSpec).toEqual({ createdAt: -1, _id: -1 });
    expect(read?.limitN).toBe(200);
    expect(read?.maxTime).toBe(5_000);
  });

  it('builds the notes index before the first read', async () => {
    const world = makeWorld();
    await world.service.listMemberNotes(world.th, HQ_ACCESS);
    expect(world.noteModel.collection.createIndex).toHaveBeenCalledWith(
      { user_id: 1, createdAt: -1, _id: -1 },
      undefined,
    );
  });

  it('stores a note with the member, the words and the author, and answers it', async () => {
    const world = makeWorld();
    const note = await world.service.addMemberNote(
      world.th,
      'Called the member back.',
      ADMIN,
      HQ_ACCESS,
    );
    expect(world.noteModel.created).toEqual([
      {
        user_id: new Types.ObjectId(world.th),
        text: 'Called the member back.',
        author_id: ADMIN.id,
        author_label: ADMIN.label,
      },
    ]);
    expect(world.notes[0]?.user_id).toBeInstanceOf(Types.ObjectId);
    expect(note).toEqual({
      id: String(world.notes[0]?._id),
      userId: world.th,
      text: 'Called the member back.',
      createdAt: (world.notes[0]!.createdAt as Date).toISOString(),
      authorId: ADMIN.id,
      authorLabel: ADMIN.label,
    });
  });

  it('answers the member id in its stored form when it was asked in capitals', async () => {
    const world = makeWorld();
    const note = await world.service.addMemberNote(
      world.th.toUpperCase(),
      'Hello',
      ADMIN,
      HQ_ACCESS,
    );
    expect(note.userId).toBe(world.th);
  });

  it('never logs the note words on create, list or delete', async () => {
    const world = makeWorld();
    const phrase = 'violet-ledger-phrase must stay out of the log';
    // The six Nest levels on `Logger.prototype` and on the static `Logger`,
    // and `console.log`, `info`, `warn`, `error` and `debug`, searched as
    // `util.inspect` prints them (depth 10), so an `Error` is read too.
    const logs = captureEveryLog();
    try {
      const added = await world.service.addMemberNote(
        world.th,
        phrase,
        ADMIN,
        HQ_ACCESS,
      );
      await world.service.listMemberNotes(world.th, HQ_ACCESS);
      await world.service.deleteMemberNote(world.th, added.id, HQ_ACCESS);
      expect(logs.dump()).not.toContain(phrase);
    } finally {
      logs.restore();
    }
  });

  it('passes a note id and a reply id to the port in lower case', async () => {
    const world = makeWorld();
    const note = world.seedNote(world.th);
    const reply = world.seedReply();
    const deleteNote = jest.spyOn(
      MongoSupportInboxNotesAdapter.prototype,
      'deleteMemberNote',
    );
    const updateReply = jest.spyOn(
      MongoSupportInboxNotesAdapter.prototype,
      'updateSavedReply',
    );
    const deleteReply = jest.spyOn(
      MongoSupportInboxNotesAdapter.prototype,
      'deleteSavedReply',
    );
    try {
      const noteId = String(note._id).toUpperCase();
      const replyId = String(reply._id).toUpperCase();
      await world.service.deleteMemberNote(world.th, noteId, HQ_ACCESS);
      await world.service.updateSavedReply(
        replyId,
        { title: 'Kept title', body: 'Kept body' },
        ADMIN,
      );
      await world.service.deleteSavedReply(replyId);
      expect(deleteNote).toHaveBeenCalledWith(noteId.toLowerCase(), [world.th]);
      expect(updateReply).toHaveBeenCalledWith(
        replyId.toLowerCase(),
        expect.objectContaining({
          title: 'Kept title',
          updatedByAdminId: ADMIN.id,
          updatedByLabel: ADMIN.label,
        }),
      );
      expect(deleteReply).toHaveBeenCalledWith(replyId.toLowerCase());
    } finally {
      deleteNote.mockRestore();
      updateReply.mockRestore();
      deleteReply.mockRestore();
    }
  });

  it('lets any admin delete a note about the member, not only its author', async () => {
    const world = makeWorld();
    const note = world.seedNote(world.th);
    await expect(
      world.service.deleteMemberNote(world.th, String(note._id), HQ_ACCESS),
    ).resolves.toBeUndefined();
    expect(world.notes).toHaveLength(0);
  });

  it('a note about another member answers 404 Note not found and stays', async () => {
    const world = makeWorld();
    const note = world.seedNote(world.vn);
    await expect(
      world.service.deleteMemberNote(world.th, String(note._id), HQ_ACCESS),
    ).rejects.toMatchObject({
      status: 404,
      message: ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
    });
    expect(world.notes).toHaveLength(1);
  });

  it.each([['not-an-id'], ['aaaaaaaaaaaa'], [String(oid())]])(
    'note id %s that is no note answers 404 Note not found',
    async (noteId) => {
      const world = makeWorld();
      world.seedNote(world.th);
      await expect(
        world.service.deleteMemberNote(world.th, noteId, HQ_ACCESS),
      ).rejects.toMatchObject({
        status: 404,
        message: ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
      });
      expect(world.notes).toHaveLength(1);
    },
  );

  describe('market scope (S14)', () => {
    it('a TH-only admin gets 404 User not found on a VN member’s notes, and reads, writes and deletes nothing', async () => {
      const world = makeWorld();
      const note = world.seedNote(world.vn);

      await expect(
        world.service.listMemberNotes(world.vn, TH_ONLY),
      ).rejects.toMatchObject(memberNotFound);
      await expect(
        world.service.addMemberNote(world.vn, 'Hi', ADMIN, TH_ONLY),
      ).rejects.toMatchObject(memberNotFound);
      await expect(
        world.service.deleteMemberNote(world.vn, String(note._id), TH_ONLY),
      ).rejects.toMatchObject(memberNotFound);

      expect(world.noteModel.find).not.toHaveBeenCalled();
      expect(world.noteModel.create).not.toHaveBeenCalled();
      expect(world.noteModel.deleteOne).not.toHaveBeenCalled();
      expect(world.notes).toHaveLength(1);
    });

    it('a member out of the admin’s markets answers exactly like an unknown member', async () => {
      const world = makeWorld();
      const outside = await world.service
        .listMemberNotes(world.vn, TH_ONLY)
        .catch((error: unknown) => error);
      const unknown = await world.service
        .listMemberNotes(String(oid()), TH_ONLY)
        .catch((error: unknown) => error);
      expect(outside).toBeInstanceOf(NotFoundException);
      expect(unknown).toBeInstanceOf(NotFoundException);
      expect((outside as NotFoundException).getResponse()).toEqual(
        (unknown as NotFoundException).getResponse(),
      );
    });

    it('checks the member against the admin’s markets in the users query itself', async () => {
      const world = makeWorld();
      await world.service.listMemberNotes(world.th, TH_ONLY);
      expect(world.userModel.findOne).toHaveBeenCalledWith({
        _id: new Types.ObjectId(world.th),
        anonymized_at: null,
        market: { $in: ['TH', null] },
      });
    });

    // Review round 1, M1: the nightly purge deletes a member's notes, then
    // anonymizes the account and keeps its users row and market, and never
    // comes back to it. A note written after that would never be erased.
    it('an erased (anonymized) member answers 404 User not found on read, write and delete, for head office too', async () => {
      const world = makeWorld();
      const erased = String(world.users[0]?._id);
      world.users[0]!.anonymized_at = new Date('2026-11-06T00:00:00.000Z');
      const note = world.seedNote(erased);
      for (const access of [HQ_ACCESS, TH_ONLY]) {
        await expect(
          world.service.listMemberNotes(erased, access),
        ).rejects.toMatchObject(memberNotFound);
        await expect(
          world.service.addMemberNote(erased, 'Too late', ADMIN, access),
        ).rejects.toMatchObject(memberNotFound);
        await expect(
          world.service.deleteMemberNote(erased, String(note._id), access),
        ).rejects.toMatchObject(memberNotFound);
      }
      expect(world.noteModel.create).not.toHaveBeenCalled();
      expect(world.noteModel.find).not.toHaveBeenCalled();
      expect(world.notes).toHaveLength(1);
    });

    it('a TH-only admin reads a TH member and a member with no market (home market)', async () => {
      const world = makeWorld();
      world.seedNote(world.th);
      world.seedNote(world.legacy);
      await expect(
        world.service.listMemberNotes(world.th, TH_ONLY),
      ).resolves.toMatchObject({ items: [expect.any(Object)] });
      await expect(
        world.service.listMemberNotes(world.legacy, TH_ONLY),
      ).resolves.toMatchObject({ items: [expect.any(Object)] });
    });

    it('a VN-only admin reads the VN member and not the member with no market', async () => {
      const world = makeWorld();
      await expect(
        world.service.listMemberNotes(world.vn, VN_ONLY),
      ).resolves.toEqual({ items: [] });
      await expect(
        world.service.listMemberNotes(world.legacy, VN_ONLY),
      ).rejects.toMatchObject(memberNotFound);
    });

    it('an empty country assignment sees no member at all', async () => {
      const world = makeWorld();
      const note = world.seedNote(world.th);
      await expect(
        world.service.listMemberNotes(world.th, EMPTY_ASSIGNMENT),
      ).rejects.toMatchObject(memberNotFound);
      await expect(
        world.service.addMemberNote(world.th, 'Hi', ADMIN, EMPTY_ASSIGNMENT),
      ).rejects.toMatchObject(memberNotFound);
      await expect(
        world.service.deleteMemberNote(
          world.th,
          String(note._id),
          EMPTY_ASSIGNMENT,
        ),
      ).rejects.toMatchObject(memberNotFound);
      expect(world.notes).toHaveLength(1);
    });

    it('head office reads every market', async () => {
      const world = makeWorld();
      for (const member of [world.th, world.vn, world.legacy]) {
        await expect(
          world.service.listMemberNotes(member, HQ_ACCESS),
        ).resolves.toEqual({ items: [] });
      }
    });

    it.each([['not-an-id'], ['aaaaaaaaaaaa'], ['']])(
      'member id %j answers 404 User not found without reading users',
      async (userId) => {
        const world = makeWorld();
        await expect(
          world.service.listMemberNotes(userId, HQ_ACCESS),
        ).rejects.toMatchObject(memberNotFound);
        expect(world.userModel.findOne).not.toHaveBeenCalled();
      },
    );

    it('refuses with 403 when no market scope is given, before reading anything', async () => {
      const world = makeWorld();
      await expect(
        world.service.listMemberNotes(world.th, undefined as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        world.service.addMemberNote(world.th, 'Hi', ADMIN, undefined as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(world.userModel.findOne).not.toHaveBeenCalled();
      expect(world.notes).toHaveLength(0);
    });
  });

  // Founder decision 4A (6 Nov 2026): notes on a closed (merged) account
  // follow the kept account, as sign-ins and orders do since #4336.
  describe('a closed (merged) account follows the kept account (#4336)', () => {
    function mergedWorld(keptOver: Row = {}, closedOver: Row = {}) {
      const world = makeWorld();
      const kept = new Types.ObjectId();
      const closed = new Types.ObjectId();
      world.users.push(
        { _id: kept, market: 'TH', merged_account_ids: [closed], ...keptOver },
        { _id: closed, market: 'TH', merged_into_user_id: kept, ...closedOver },
      );
      return { world, kept: String(kept), closed: String(closed) };
    }

    it('a note written to the closed account is stored on, and answered for, the kept account', async () => {
      const { world, kept, closed } = mergedWorld();
      const note = await world.service.addMemberNote(
        closed,
        'Asked twice',
        ADMIN,
        HQ_ACCESS,
      );
      expect(note.userId).toBe(kept);
      expect(String(world.notes[0]?.user_id)).toBe(kept);
    });

    it('either account reads the kept account’s notes and the closed account’s older ones, newest first', async () => {
      const { world, kept, closed } = mergedWorld();
      world.seedNote(closed, {
        text: 'Before the merge',
        createdAt: new Date('2026-10-01T02:00:00.000Z'),
      });
      world.seedNote(kept, {
        text: 'After the merge',
        createdAt: new Date('2026-10-05T02:00:00.000Z'),
      });
      world.seedNote(world.th, { text: 'Someone else' });
      for (const asked of [kept, closed]) {
        const answer = await world.service.listMemberNotes(asked, TH_ONLY);
        expect(answer.items.map((row: { text: string }) => row.text)).toEqual([
          'After the merge',
          'Before the merge',
        ]);
      }
    });

    it('a note on either account is deleted through either one', async () => {
      const { world, kept, closed } = mergedWorld();
      const older = world.seedNote(closed);
      const newer = world.seedNote(kept);
      await world.service.deleteMemberNote(kept, String(older._id), HQ_ACCESS);
      await world.service.deleteMemberNote(
        closed,
        String(newer._id),
        HQ_ACCESS,
      );
      expect(world.notes).toHaveLength(0);
    });

    it('the kept account decides the market and the erasure: out of scope or erased, the closed account answers 404 too', async () => {
      const vnKept = mergedWorld({ market: 'VN' });
      await expect(
        vnKept.world.service.addMemberNote(vnKept.closed, 'Hi', ADMIN, TH_ONLY),
      ).rejects.toMatchObject(memberNotFound);
      const erasedKept = mergedWorld({ anonymized_at: new Date() });
      await expect(
        erasedKept.world.service.listMemberNotes(erasedKept.closed, HQ_ACCESS),
      ).rejects.toMatchObject(memberNotFound);
      expect(vnKept.world.notes).toHaveLength(0);
    });

    it('a merge link that cannot be followed is refused with 404, never read as not merged', async () => {
      const world = makeWorld();
      const closed = new Types.ObjectId();
      // Points at an account that does not exist.
      world.users.push({
        _id: closed,
        market: 'TH',
        merged_into_user_id: new Types.ObjectId(),
      });
      await expect(
        world.service.addMemberNote(String(closed), 'Hi', ADMIN, HQ_ACCESS),
      ).rejects.toMatchObject(memberNotFound);
      expect(world.notes).toHaveLength(0);
    });

    it('is recorded as forwarded in the merge inventory', () => {
      expect(
        MEMBER_MERGE_COLLECTION_INVENTORY.find(
          (row) =>
            row.field ===
            'support-inbox/schemas/support-member-note.schema.ts::SupportMemberNote.user_id',
        ),
      ).toMatchObject({ disposition: 'forward', slice: 'C' });
    });

    it('a closed account erased on its own is not read with the kept account', async () => {
      const { world, kept, closed } = mergedWorld(
        {},
        { anonymized_at: new Date() },
      );
      world.seedNote(closed, { text: 'Left by its own erasure' });
      world.seedNote(kept, { text: 'Kept' });
      const answer = await world.service.listMemberNotes(kept, HQ_ACCESS);
      expect(answer.items.map((row: { text: string }) => row.text)).toEqual([
        'Kept',
      ]);
    });
  });

  describe('PDPA erasure', () => {
    // Founder decision 1A (6 Nov 2026): notes are left out of the member's
    // self-serve export and given on request through the rights process.
    it('offers no export of notes: they are given on request, not in the self-serve bundle', () => {
      expect(
        (world0().service as unknown as Record<string, unknown>).gatherForUser,
      ).toBeUndefined();
    });

    it('erases every note about the member and no other member’s', async () => {
      const world = makeWorld();
      world.seedNote(world.th);
      world.seedNote(world.th);
      world.seedNote(world.vn);
      await expect(
        world.service.deleteForUser(new Types.ObjectId(world.th)),
      ).resolves.toBe(2);
      expect(world.notes.map((row) => String(row.user_id))).toEqual([world.vn]);
    });
  });
});

describe('SupportInboxNotesService: saved replies (#4273 slice 2)', () => {
  it('lists the team’s replies by title in the contract shape', async () => {
    const world = makeWorld();
    const withdrawal = world.seedReply({ title: 'Withdrawal time' });
    world.seedReply({ title: 'Missing cashback' });
    world.seedReply({ title: 'apology' });

    const answer = await world.service.listSavedReplies();

    expect(answer.items.map((reply: { title: string }) => reply.title)).toEqual(
      ['apology', 'Missing cashback', 'Withdrawal time'],
    );
    expect(answer.items[2]).toEqual({
      id: String(withdrawal._id),
      title: 'Withdrawal time',
      body: 'We are checking your withdrawal.',
      updatedAt: '2026-10-01T02:00:00.000Z',
      updatedByLabel: OTHER_ADMIN.label,
    });
  });

  it('bounds the list read at the cap with a time cap', async () => {
    const world = makeWorld();
    await world.service.listSavedReplies();
    const read = world.replyModel.queries[world.replyModel.queries.length - 1];
    // Twice the cap: a reply kept after a failed back-out still lists.
    expect(read?.limitN).toBe(2 * ADMIN_V2_INBOX_SAVED_REPLIES_MAX);
    expect(read?.maxTime).toBe(5_000);
    expect(read?.sortSpec).toEqual({ _id: 1 });
  });

  it('adds a reply with the admin who saved it', async () => {
    const world = makeWorld();
    const reply = await world.service.addSavedReply(
      { title: 'Hello', body: 'Hello, how can we help?' },
      ADMIN,
    );
    expect(world.replyModel.created).toEqual([
      {
        title: 'Hello',
        body: 'Hello, how can we help?',
        updated_by_admin_id: ADMIN.id,
        updated_by_label: ADMIN.label,
      },
    ]);
    expect(reply).toEqual({
      id: String(world.replies[0]?._id),
      title: 'Hello',
      body: 'Hello, how can we help?',
      updatedAt: (world.replies[0]!.updatedAt as Date).toISOString(),
      updatedByLabel: ADMIN.label,
    });
  });

  it('takes the 100th reply and refuses the 101st with 409, storing nothing', async () => {
    const world = makeWorld();
    for (let i = 0; i < ADMIN_V2_INBOX_SAVED_REPLIES_MAX - 1; i += 1) {
      world.seedReply({ title: `Reply ${i}` });
    }
    await world.service.addSavedReply({ title: '100th', body: 'x' }, ADMIN);
    expect(world.replies).toHaveLength(ADMIN_V2_INBOX_SAVED_REPLIES_MAX);

    const refused = await world.service
      .addSavedReply({ title: '101st', body: 'x' }, ADMIN)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).message).toBe(
      ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
    );
    // Refused before any insert: only the 100th was ever written.
    expect(world.replyModel.create).toHaveBeenCalledTimes(1);
    expect(world.replies).toHaveLength(ADMIN_V2_INBOX_SAVED_REPLIES_MAX);
    expect(world.replies.map((row) => row.title)).not.toContain('101st');
  });

  it('backs its own row out when another add filled the last place in the meantime', async () => {
    const world = makeWorld();
    for (let i = 0; i < ADMIN_V2_INBOX_SAVED_REPLIES_MAX - 1; i += 1) {
      world.seedReply({ title: `Reply ${i}` });
    }
    // The other add lands between this add's count and its insert.
    const create = world.replyModel.create.getMockImplementation()!;
    world.replyModel.create.mockImplementationOnce(async (doc: Row) => {
      world.seedReply({ title: 'The other add' });
      return create(doc);
    });

    await expect(
      world.service.addSavedReply({ title: 'Late', body: 'x' }, ADMIN),
    ).rejects.toMatchObject({
      status: 409,
      message: ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
    });
    expect(world.replies).toHaveLength(ADMIN_V2_INBOX_SAVED_REPLIES_MAX);
    expect(world.replies.map((row) => row.title)).toContain('The other add');
    expect(world.replies.map((row) => row.title)).not.toContain('Late');
  });

  // Review round 1, L4: the row is stored and cannot be taken back out, so
  // the add is answered as made (and the controller records its event),
  // never as a 409 that leaves an unrecorded 101st reply behind.
  it('answers the add as made, and logs it without the words, when the back-out itself fails', async () => {
    const world = makeWorld();
    for (let i = 0; i < ADMIN_V2_INBOX_SAVED_REPLIES_MAX - 1; i += 1) {
      world.seedReply({ title: `Reply ${i}` });
    }
    const create = world.replyModel.create.getMockImplementation()!;
    world.replyModel.create.mockImplementationOnce(async (doc: Row) => {
      world.seedReply({ title: 'The other add' });
      return create(doc);
    });
    world.replyModel.deleteOne.mockRejectedValueOnce(new Error('mongo blip'));
    const logger = (
      world.service as unknown as {
        logger: { error: (message: string) => void };
      }
    ).logger;
    const errors = jest
      .spyOn(logger, 'error')
      .mockImplementation(() => undefined);

    const reply = await world.service.addSavedReply(
      { title: 'Late', body: 'secret words' },
      ADMIN,
    );

    expect(reply).toMatchObject({ title: 'Late', body: 'secret words' });
    expect(world.replies).toHaveLength(ADMIN_V2_INBOX_SAVED_REPLIES_MAX + 1);
    expect(errors).toHaveBeenCalledWith(
      'support.saved_reply_cap_backout_failed',
    );
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/secret|Late/);
    const listed = await world.service.listSavedReplies();
    expect(listed.items.map((row: { title: string }) => row.title)).toContain(
      'Late',
    );
  });

  it('counts with a time cap', async () => {
    const world = makeWorld();
    await world.service.addSavedReply({ title: 'A', body: 'B' }, ADMIN);
    const counts = world.replyModel.queries.filter(
      (query) => query.maxTime !== undefined && query.limitN === undefined,
    );
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every((query) => query.maxTime === 5_000)).toBe(true);
  });

  it('replaces a reply’s title and words and names the admin who changed it', async () => {
    const world = makeWorld();
    const row = world.seedReply();
    const reply = await world.service.updateSavedReply(
      String(row._id),
      { title: 'New title', body: 'New words' },
      ADMIN,
    );
    expect(world.replyModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: row._id },
      {
        $set: {
          title: 'New title',
          body: 'New words',
          updated_by_admin_id: ADMIN.id,
          updated_by_label: ADMIN.label,
        },
      },
      { returnDocument: 'after' },
    );
    expect(reply).toEqual({
      id: String(row._id),
      title: 'New title',
      body: 'New words',
      updatedAt: (world.replies[0]!.updatedAt as Date).toISOString(),
      updatedByLabel: ADMIN.label,
    });
  });

  it('deletes a reply', async () => {
    const world = makeWorld();
    const row = world.seedReply();
    world.seedReply({ title: 'Kept' });
    await expect(
      world.service.deleteSavedReply(String(row._id)),
    ).resolves.toBeUndefined();
    expect(world.replies.map((reply) => reply.title)).toEqual(['Kept']);
  });

  it.each([['not-an-id'], ['aaaaaaaaaaaa'], [String(oid())]])(
    'reply id %s that is no reply answers 404 Saved reply not found on change and delete',
    async (replyId) => {
      const world = makeWorld();
      world.seedReply();
      const notFound = {
        status: 404,
        message: ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
      };
      await expect(
        world.service.updateSavedReply(
          replyId,
          { title: 'A', body: 'B' },
          ADMIN,
        ),
      ).rejects.toMatchObject(notFound);
      await expect(
        world.service.deleteSavedReply(replyId),
      ).rejects.toMatchObject(notFound);
      expect(world.replies).toHaveLength(1);
      expect(world.replies[0]?.title).toBe('Withdrawal time');
    },
  );
});

/**
 * The fakes above store any field. Mongoose (strict, the default) drops a
 * path the schema does not declare, so without these a note could answer 201
 * and log its event while nothing about the member is stored.
 */
describe('notes and saved replies survive the Mongoose cast (#4273)', () => {
  type CastableUpdate = {
    getUpdate: () => Row;
    _castUpdate: (update: Row) => Row | undefined;
  };
  const Note =
    mongoose.models.SupportMemberNoteStrictProbe ??
    mongoose.model('SupportMemberNoteStrictProbe', SupportMemberNoteSchema);
  const Reply =
    mongoose.models.SupportSavedReplyStrictProbe ??
    mongoose.model('SupportSavedReplyStrictProbe', SupportSavedReplySchema);

  it('keeps every field of a new note, and requires each of them', async () => {
    const world = makeWorld();
    await world.service.addMemberNote(
      world.th,
      'Called back.',
      ADMIN,
      HQ_ACCESS,
    );
    const sent = world.noteModel.created[0]!;
    const doc = new Note(sent);
    await expect(doc.validate()).resolves.toBeUndefined();
    const { _id, ...kept } = doc.toObject() as Row;
    expect(_id).toBeInstanceOf(Types.ObjectId);
    expect(kept).toEqual(sent);
    for (const path of Object.keys(sent)) {
      expect([path, SupportMemberNoteSchema.path(path)?.isRequired]).toEqual([
        path,
        true,
      ]);
    }
    expect(SupportMemberNoteSchema.path('user_id')?.instance).toBe('ObjectId');
  });

  it('keeps every field of a new saved reply and of a change to one', async () => {
    const world = makeWorld();
    await world.service.addSavedReply({ title: 'Hi', body: 'Hello' }, ADMIN);
    const sent = world.replyModel.created[0]!;
    const doc = new Reply(sent);
    await expect(doc.validate()).resolves.toBeUndefined();
    const { _id, ...kept } = doc.toObject() as Row;
    expect(_id).toBeInstanceOf(Types.ObjectId);
    expect(kept).toEqual(sent);

    const row = world.seedReply();
    await world.service.updateSavedReply(
      String(row._id),
      { title: 'New', body: 'Words' },
      ADMIN,
    );
    const update = world.replyModel.findOneAndUpdate.mock.calls[0]?.[1] as Row;
    const query = Reply.updateOne(
      { _id: row._id },
      update,
    ) as unknown as CastableUpdate;
    expect(query._castUpdate(query.getUpdate())).toEqual(update);
  });

  it('keeps the time each was written: both schemas stamp createdAt and updatedAt', () => {
    expect(SupportMemberNoteSchema.get('timestamps')).toBe(true);
    expect(SupportSavedReplySchema.get('timestamps')).toBe(true);
    expect(SupportMemberNoteSchema.get('collection')).toBe(
      'support_member_notes',
    );
    expect(SupportSavedReplySchema.get('collection')).toBe(
      'support_saved_replies',
    );
  });

  it('declares the notes index the bootstrap builds', () => {
    expect(SUPPORT_MEMBER_NOTE_INDEXES).toEqual([
      { keys: { user_id: 1, createdAt: -1, _id: -1 } },
    ]);
    const declared = SupportMemberNoteSchema.indexes().map(([keys]) => keys);
    for (const spec of SUPPORT_MEMBER_NOTE_INDEXES) {
      expect(declared).toContainEqual(spec.keys);
    }
  });
});
