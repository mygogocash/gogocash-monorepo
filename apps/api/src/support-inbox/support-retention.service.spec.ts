import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { captureEveryLog } from '../test-support/capture-every-log';

import {
  parseSupportRetentionSweepOptions,
  supportRetentionSweepRunOptions,
} from '../../scripts/support-retention-sweep';
import { MongoSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.mongo.adapter';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportRetentionCron } from './support-retention.cron';
import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import {
  SupportRetentionPort,
  type SupportRetentionDuePage,
  type SupportRetentionDueThread,
} from './support-retention.port';
import {
  isSupportRetentionSweepEnabled,
  SupportRetentionService,
  type SupportRetentionReport,
} from './support-retention.service';

/**
 * S14 (plan 2026-09-27 §14, D-13, T5): the support retention sweep.
 *
 * Threads are kept until `retain_until` (last activity + 730 days), longer
 * while the member has an open missing-order claim. "GoGoCash updates" items
 * go 12 months after delivery. The sweep ships OFF behind
 * SUPPORT_RETENTION_SWEEP_ENABLED; a dry run reports counts and writes nothing.
 */

type Row = Record<string, unknown>;

const oid = () => new Types.ObjectId();
const NOW = new Date('2026-09-27T20:30:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const daysAhead = (n: number) => new Date(NOW.getTime() + n * DAY);
const idAt = (at: Date) =>
  Types.ObjectId.createFromTime(Math.floor(at.getTime() / 1000));

const ENV_KEYS = ['SUPPORT_RETENTION_SWEEP_ENABLED', 'CRON_ENABLED'] as const;

describe('isSupportRetentionSweepEnabled', () => {
  it('opens only on the literal 1', () => {
    expect(
      isSupportRetentionSweepEnabled({ SUPPORT_RETENTION_SWEEP_ENABLED: '1' }),
    ).toBe(true);
    for (const value of [undefined, '', '0', 'true', ' 1 ', 'yes', '01']) {
      expect(
        isSupportRetentionSweepEnabled({
          SUPPORT_RETENTION_SWEEP_ENABLED: value,
        }),
      ).toBe(false);
    }
  });
});

describe('SupportRetentionService', () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  /** A world with one of every case the sweep must tell apart. */
  function seedWorld() {
    const fake = makeFakes();
    const disputed = oid();
    const settled = oid();
    fake.missingOrders.push(
      { _id: oid(), user_id: disputed, status: 'under_review' },
      { _id: oid(), user_id: settled, status: 'approved' },
      { _id: oid(), user_id: settled, status: 'rejected' },
    );

    const expiredLine = fake.seedThread({
      channel: 'line_oa',
      gogocash_user_id: null,
      retain_until: daysAgo(3),
    });
    const expiredInApp = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(settled),
      gogocash_user_id: settled,
      retain_until: daysAgo(1),
    });
    const disputedThread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(disputed),
      gogocash_user_id: disputed,
      retain_until: daysAgo(2),
    });
    const active = fake.seedThread({
      channel: 'messenger',
      retain_until: daysAhead(10),
    });
    // Pre-S4 row never touched since: no retain_until, so never swept.
    const unscheduled = fake.seedThread({ channel: 'line_oa' });
    delete unscheduled.retain_until;

    for (const thread of [
      expiredLine,
      expiredInApp,
      disputedThread,
      active,
      unscheduled,
    ]) {
      fake.seedMessage({ thread_id: thread._id, createdAt: daysAgo(800) });
      fake.seedMessage({ thread_id: thread._id, createdAt: daysAgo(740) });
    }

    // "GoGoCash updates": 13 months old goes, 11 months old stays.
    const oldItem = fake.seedItem(daysAgo(400));
    const freshItem = fake.seedItem(daysAgo(330));
    const staleCursor = fake.seedCursor({
      read_through_at: daysAgo(400),
      updatedAt: daysAgo(390),
    });
    const liveCursor = fake.seedCursor({
      read_through_at: daysAgo(400),
      updatedAt: daysAgo(3),
    });
    const recentCursor = fake.seedCursor({
      read_through_at: daysAgo(2),
      updatedAt: daysAgo(2),
    });

    return {
      fake,
      expiredLine,
      expiredInApp,
      disputedThread,
      active,
      unscheduled,
      oldItem,
      freshItem,
      staleCursor,
      liveCursor,
      recentCursor,
    };
  }

  it('a dry run reports what would go and deletes nothing, even with the flag off', async () => {
    delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    const world = seedWorld();
    const before = world.fake.snapshot();

    const report = await world.fake.service.sweep({ dryRun: true, now: NOW });

    expect(report).toEqual<SupportRetentionReport>({
      mode: 'dry_run',
      threads_due: 3,
      threads_paused_open_dispute: 1,
      threads_deleted: 2,
      threads_kept_new_activity: 0,
      threads_unscheduled: 1,
      messages_deleted: 4,
      campaign_inbox_items_deleted: 1,
      campaign_inbox_cursors_deleted: 1,
      truncated: false,
    });
    expect(world.fake.snapshot()).toEqual(before);
    expect(world.fake.writes).toEqual([]);
  });

  it('refuses to delete while SUPPORT_RETENTION_SWEEP_ENABLED is not 1', async () => {
    const world = seedWorld();
    for (const value of [undefined, '0', 'true']) {
      if (value === undefined)
        delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
      else process.env.SUPPORT_RETENTION_SWEEP_ENABLED = value;
      await expect(
        world.fake.service.sweep({ dryRun: false, now: NOW }),
      ).rejects.toMatchObject({ code: 'SUPPORT_RETENTION_SWEEP_DISABLED' });
    }
    expect(world.fake.writes).toEqual([]);
  });

  it('with the flag on, deletes messages then threads past retain_until, and matches the dry run', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const world = seedWorld();
    const dry = await world.fake.service.sweep({ dryRun: true, now: NOW });

    const report = await world.fake.service.sweep({ dryRun: false, now: NOW });

    expect(report).toEqual({ ...dry, mode: 'apply' });
    expect(world.fake.threads.map((row) => String(row._id)).sort()).toEqual(
      [world.disputedThread, world.active, world.unscheduled]
        .map((row) => String(row._id))
        .sort(),
    );
    // Each surviving thread keeps its messages; deleted threads keep none.
    const survivors = new Set(world.fake.threads.map((row) => String(row._id)));
    expect(
      world.fake.messages.every((row) => survivors.has(String(row.thread_id))),
    ).toBe(true);
    expect(world.fake.messages).toHaveLength(6);
    // Messages of a thread are deleted before the thread itself.
    const expiredId = String(world.expiredLine._id);
    // The last delete sweeps any message still pointing at the deleted thread.
    const order = world.fake.writes
      .filter((write) => write.ref === expiredId)
      .map((write) => write.op);
    expect(order).toEqual([
      'messages.deleteMany',
      'threads.deleteOne',
      'messages.deleteMany',
    ]);

    expect(world.fake.items.map((row) => String(row._id))).toEqual([
      String(world.freshItem._id),
    ]);
    expect(world.fake.cursors.map((row) => String(row._id)).sort()).toEqual(
      [world.liveCursor._id, world.recentCursor._id].map(String).sort(),
    );

    // A second run finds nothing left to do (idempotent).
    const again = await world.fake.service.sweep({ dryRun: false, now: NOW });
    expect(again).toMatchObject({
      threads_deleted: 0,
      messages_deleted: 0,
      threads_paused_open_dispute: 1,
      campaign_inbox_items_deleted: 0,
      campaign_inbox_cursors_deleted: 0,
    });
  });

  it('keeps a thread that became active during the sweep, and its new message', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    const retainUntil = daysAgo(1);
    const thread = fake.seedThread({ retain_until: retainUntil });
    fake.seedMessage({ thread_id: thread._id, createdAt: daysAgo(731) });
    // A member writes in the same instant: new message, retain_until moves.
    fake.hooks.afterMessageDelete = () => {
      fake.seedMessage({ thread_id: thread._id, createdAt: NOW });
      thread.retain_until = daysAhead(730);
    };

    const report = await fake.service.sweep({ dryRun: false, now: NOW });

    expect(report).toMatchObject({
      threads_deleted: 0,
      threads_kept_new_activity: 1,
      messages_deleted: 1,
    });
    expect(fake.threads).toHaveLength(1);
    expect(fake.messages.map((row) => row.createdAt)).toEqual([NOW]);
  });

  it('deletes a message that landed between the two deletes without moving retain_until, so nothing outlives the thread', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    const retainUntil = daysAgo(1);
    const thread = fake.seedThread({ retain_until: retainUntil });
    fake.seedMessage({ thread_id: thread._id, createdAt: daysAgo(731) });
    // A writer inserts after the bounded delete but has not moved
    // retain_until yet (for example a staff reply claim), so the conditional
    // thread delete still matches.
    fake.hooks.afterMessageDelete = () => {
      fake.seedMessage({ thread_id: thread._id, createdAt: NOW });
    };

    const report = await fake.service.sweep({ dryRun: false, now: NOW });

    expect(report).toMatchObject({
      threads_deleted: 1,
      threads_kept_new_activity: 0,
      messages_deleted: 2,
    });
    expect(fake.threads).toHaveLength(0);
    // No orphan: neither retention nor erasure could reach it later.
    expect(fake.messages).toHaveLength(0);
  });

  it('a dry run counts every message of a due thread, including ones newer than retain_until', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    const thread = fake.seedThread({ retain_until: daysAgo(1) });
    fake.seedMessage({ thread_id: thread._id, createdAt: daysAgo(731) });
    // A staff reply whose thread write failed: newer than retain_until.
    fake.seedMessage({ thread_id: thread._id, createdAt: daysAgo(0.5) });

    const dry = await fake.service.sweep({ dryRun: true, now: NOW });
    const apply = await fake.service.sweep({ dryRun: false, now: NOW });

    expect(dry.messages_deleted).toBe(2);
    expect(apply).toEqual({ ...dry, mode: 'apply' });
    expect(fake.messages).toHaveLength(0);
  });

  it('purges "GoGoCash updates" rows in capped batches and says so; the next run continues', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    for (let i = 0; i < 5; i += 1) fake.seedItem(daysAgo(400 + i));
    const fresh = fake.seedItem(daysAgo(30));
    for (let i = 0; i < 3; i += 1) {
      fake.seedCursor({
        read_through_at: daysAgo(500 + i),
        updatedAt: daysAgo(400 + i),
      });
    }
    const live = fake.seedCursor({
      read_through_at: daysAgo(500),
      updatedAt: daysAgo(3),
    });
    const capped = { maxCampaignRows: 3, campaignPageSize: 2 };

    const dry = await fake.service.sweep({ dryRun: true, now: NOW, ...capped });
    expect(dry).toMatchObject({
      campaign_inbox_items_deleted: 3,
      campaign_inbox_cursors_deleted: 3,
      truncated: true,
    });

    const first = await fake.service.sweep({
      dryRun: false,
      now: NOW,
      ...capped,
    });
    expect(first).toEqual({ ...dry, mode: 'apply' });
    expect(fake.items).toHaveLength(3);
    expect(fake.cursors).toHaveLength(1);
    // Never one unbounded statement: every delete names at most one page of
    // ids, and still carries the retention rule.
    const campaignDeletes = fake.writes.filter(
      (write) =>
        write.op === 'items.deleteMany' || write.op === 'cursors.deleteMany',
    );
    expect(campaignDeletes.length).toBeGreaterThan(2);
    for (const write of campaignDeletes) {
      const ids = (write.filter._id as { $in?: unknown[] } | undefined)?.$in;
      expect(Array.isArray(ids)).toBe(true);
      expect(ids?.length).toBeLessThanOrEqual(2);
      expect(
        write.op === 'items.deleteMany'
          ? write.filter.created_at
          : write.filter.updatedAt,
      ).toBeDefined();
    }

    const rest = await fake.service.sweep({ dryRun: false, now: NOW });
    expect(rest).toMatchObject({
      campaign_inbox_items_deleted: 2,
      campaign_inbox_cursors_deleted: 0,
      truncated: false,
    });
    expect(fake.items.map((row) => String(row._id))).toEqual([
      String(fresh._id),
    ]);
    expect(fake.cursors.map((row) => String(row._id))).toEqual([
      String(live._id),
    ]);
  });

  it('never deletes a read cursor that moved between the page read and the delete', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    const cursor = fake.seedCursor({
      read_through_at: daysAgo(500),
      updatedAt: daysAgo(400),
    });
    // The member opens the feed just after the sweep read the page.
    fake.hooks.afterCursorFind = () => {
      cursor.read_through_at = NOW;
      cursor.updatedAt = NOW;
    };

    const report = await fake.service.sweep({ dryRun: false, now: NOW });

    expect(report.campaign_inbox_cursors_deleted).toBe(0);
    expect(fake.cursors).toHaveLength(1);
  });

  it('stops at the per-run cap and says so; the next run continues', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    for (let i = 0; i < 5; i += 1) {
      fake.seedThread({ retain_until: daysAgo(10 - i) });
    }
    const first = await fake.service.sweep({
      dryRun: false,
      now: NOW,
      maxThreads: 2,
    });
    expect(first).toMatchObject({ threads_deleted: 2, truncated: true });
    expect(fake.threads).toHaveLength(3);

    const rest = await fake.service.sweep({ dryRun: false, now: NOW });
    expect(rest).toMatchObject({ threads_deleted: 3, truncated: false });
    expect(fake.threads).toHaveLength(0);
  });

  it('pages past paused threads so they cannot stall the sweep', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = makeFakes();
    const disputed = oid();
    fake.missingOrders.push({
      _id: oid(),
      user_id: disputed,
      status: 'pending',
    });
    for (let i = 0; i < 3; i += 1) {
      fake.seedThread({
        gogocash_user_id: disputed,
        retain_until: daysAgo(20 - i),
      });
    }
    const loose = fake.seedThread({ retain_until: daysAgo(1) });

    const report = await fake.service.sweep({
      dryRun: false,
      now: NOW,
      maxThreads: 1,
      pageSize: 2,
    });

    expect(report).toMatchObject({
      threads_paused_open_dispute: 3,
      threads_deleted: 1,
    });
    expect(fake.threads.some((row) => row._id === loose._id)).toBe(false);
  });

  it('reports counts only: no ids, members or message text', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const world = seedWorld();
    const report = await world.fake.service.sweep({ dryRun: false, now: NOW });
    const json = JSON.stringify(report);
    expect(json).not.toMatch(/[0-9a-f]{24}/);
    for (const value of Object.values(report)) {
      expect(['number', 'boolean', 'string']).toContain(typeof value);
    }
  });
});

/**
 * #6468 Part 3. What the sweep reads, what it logs, and how it drives the
 * port. A member's words are in the stored rows on purpose: the sweep must
 * not read them, and must not log them at any level or to a stream.
 */
const MEMBER_TEXT = 'violet ledger pigeon asks about order 7731';
const MEMBER_NAME = 'Synthetic Somchai Contactable';
const MEMBER_CONTACT = 'synthetic.member@example.invalid';

type PortStep =
  | 'countUnscheduledThreads'
  | 'listDueThreads'
  | 'countMessagesOf'
  | 'deleteMessagesUpTo'
  | 'deleteThreadIfUnmoved'
  | 'deleteMessagesOf';

/** A port that answers from a script and writes every call to one list. */
class ScriptedPort extends SupportRetentionPort {
  readonly calls: Array<{ step: PortStep; args: unknown[] }> = [];

  constructor(
    private readonly script: {
      pages?: SupportRetentionDueThread[][];
      failOn?: PortStep;
      /** The thread's retain-until time moved: the conditional delete misses. */
      moved?: boolean;
    } = {},
  ) {
    super();
  }

  private async answer<T>(
    step: PortStep,
    args: unknown[],
    value: () => T,
  ): Promise<T> {
    this.calls.push({ step, args });
    if (this.script.failOn === step) {
      throw new Error(`stand-in: ${step} failed`);
    }
    return value();
  }

  countUnscheduledThreads() {
    return this.answer('countUnscheduledThreads', [], () => 2);
  }

  listDueThreads(page: SupportRetentionDuePage) {
    return this.answer(
      'listDueThreads',
      [page],
      () => this.script.pages?.shift() ?? [],
    );
  }

  countMessagesOf(threadId: string) {
    return this.answer('countMessagesOf', [threadId], () => 3);
  }

  deleteMessagesUpTo(threadId: string, retainUntil: Date) {
    return this.answer('deleteMessagesUpTo', [threadId, retainUntil], () => 4);
  }

  deleteThreadIfUnmoved(threadId: string, retainUntil: Date) {
    return this.answer(
      'deleteThreadIfUnmoved',
      [threadId, retainUntil],
      () => !this.script.moved,
    );
  }

  deleteMessagesOf(threadId: string) {
    return this.answer('deleteMessagesOf', [threadId], () => 5);
  }
}

describe('SupportRetentionService on the retention port (#6468 Part 3)', () => {
  const previous = process.env.SUPPORT_RETENTION_SWEEP_ENABLED;

  afterEach(() => {
    jest.restoreAllMocks();
    if (previous === undefined) {
      delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    } else {
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = previous;
    }
  });

  const due = (n: number, over: Partial<SupportRetentionDueThread> = {}) => ({
    id: String(new Types.ObjectId(`64b1${n.toString(16).padStart(20, '0')}`)),
    memberId: null,
    retainUntil: daysAgo(n),
    ...over,
  });

  /** The service over a scripted port, with stand-in models for the rest. */
  function build(script: ConstructorParameters<typeof ScriptedPort>[0] = {}) {
    const port = new ScriptedPort(script);
    const writes: Write[] = [];
    const reads: Read[] = [];
    const hooks: FakeHooks = {};
    const missingOrders: Row[] = [];
    const service = new SupportRetentionService(
      port,
      new MongoSupportInboxMemberRecordsAdapter(
        fakeModel(
          'missingOrders',
          missingOrders,
          writes,
          hooks,
          reads,
        ) as never,
        undefined as never,
        undefined as never,
      ),
      new MongoSupportCampaignInboxPurgeAdapter(
        fakeModel('items', [], writes, hooks, reads) as never,
        fakeModel('cursors', [], writes, hooks, reads) as never,
      ),
    );
    return { service, port, writes, reads, missingOrders };
  }

  it('drives one due thread through the port in order: the unscheduled count, a page, the bounded message delete, the conditional thread delete, the straggler delete', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const thread = due(3);
    const { service, port } = build({ pages: [[thread]] });

    const report = await service.sweep({ dryRun: false, now: NOW });

    expect(port.calls).toEqual([
      { step: 'countUnscheduledThreads', args: [] },
      {
        step: 'listDueThreads',
        args: [{ now: NOW, after: null, limit: 200 }],
      },
      {
        step: 'deleteMessagesUpTo',
        args: [thread.id, thread.retainUntil],
      },
      {
        step: 'deleteThreadIfUnmoved',
        args: [thread.id, thread.retainUntil],
      },
      { step: 'deleteMessagesOf', args: [thread.id] },
    ]);
    expect(report).toMatchObject({
      mode: 'apply',
      threads_unscheduled: 2,
      threads_due: 1,
      threads_deleted: 1,
      messages_deleted: 9,
      truncated: false,
    });
  });

  it('counts the thread messages in a dry run and deletes nothing', async () => {
    const thread = due(3);
    const { service, port } = build({ pages: [[thread]] });

    const report = await service.sweep({ dryRun: true, now: NOW });

    expect(port.calls.map((call) => call.step)).toEqual([
      'countUnscheduledThreads',
      'listDueThreads',
      'countMessagesOf',
    ]);
    expect(port.calls[2].args).toEqual([thread.id]);
    expect(report).toMatchObject({
      mode: 'dry_run',
      threads_deleted: 1,
      messages_deleted: 3,
    });
  });

  it('starts the next page after the last thread of the page before, with the same limit', async () => {
    const [a, b, c] = [due(5), due(4), due(3)];
    const { service, port } = build({ pages: [[a, b], [c]] });

    await service.sweep({ dryRun: true, now: NOW, pageSize: 2 });

    const pages = port.calls
      .filter((call) => call.step === 'listDueThreads')
      .map((call) => call.args[0]);
    expect(pages).toEqual([
      { now: NOW, after: null, limit: 2 },
      { now: NOW, after: b, limit: 2 },
    ]);
  });

  it('reads the clock when the caller leaves now out: the page is asked for the instant the clock shows', async () => {
    // Every other test passes `now`, so without this nothing in CI reads the
    // clock default. Only Date is faked: the timers and the microtask queue
    // run as they do in production.
    const clock = new Date('2026-11-17T03:00:00.000Z');
    jest.useFakeTimers({
      now: clock,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      const { service, port } = build({ pages: [[due(3)]] });

      await service.sweep({ dryRun: true });

      const pages = port.calls
        .filter((call) => call.step === 'listDueThreads')
        .map((call) => call.args[0]);
      expect(pages).toEqual([{ now: clock, after: null, limit: 200 }]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a thread whose time moved, counts it, and leaves its messages after the first delete', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const { service, port } = build({ pages: [[due(3)]], moved: true });

    const report = await service.sweep({ dryRun: false, now: NOW });

    expect(port.calls.map((call) => call.step)).toEqual([
      'countUnscheduledThreads',
      'listDueThreads',
      'deleteMessagesUpTo',
      'deleteThreadIfUnmoved',
    ]);
    expect(report).toMatchObject({
      threads_deleted: 0,
      threads_kept_new_activity: 1,
      messages_deleted: 4,
    });
  });

  it('looks up open disputes once per page for each distinct member, in first-seen order, as ids, and keeps the paused thread untouched', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const m1 = String(oid());
    const m2 = String(oid());
    const [a, b, c, d] = [
      due(6, { memberId: m1 }),
      due(5, { memberId: m2 }),
      due(4, { memberId: m1 }),
      due(3),
    ];
    const { service, port, reads, missingOrders } = build({
      pages: [[a, b, c, d]],
    });
    missingOrders.push({
      _id: oid(),
      user_id: new Types.ObjectId(m2),
      status: 'pending',
    });

    const report = await service.sweep({ dryRun: false, now: NOW });

    const lookups = reads.filter((read) => read.model === 'missingOrders');
    expect(lookups).toHaveLength(1);
    const members = (lookups[0].filter.user_id as { $in: unknown[] }).$in;
    expect(members.every((id) => id instanceof Types.ObjectId)).toBe(true);
    expect(members.map(String)).toEqual([m1, m2]);
    expect(lookups[0].filter.status).toEqual({
      $in: ['pending', 'under_review', 'investigating'],
    });
    // The thread of the member with an open claim is not touched at all.
    const touched = port.calls
      .filter((call) => call.step === 'deleteMessagesUpTo')
      .map((call) => call.args[0]);
    expect(touched).toEqual([a.id, c.id, d.id]);
    expect(report).toMatchObject({
      threads_due: 4,
      threads_paused_open_dispute: 1,
      threads_deleted: 3,
    });
  });

  it('reads no missing orders for a page where no thread has a member', async () => {
    const { service, reads } = build({ pages: [[due(3), due(2)]] });
    await service.sweep({ dryRun: true, now: NOW });
    expect(reads.filter((read) => read.model === 'missingOrders')).toEqual([]);
  });

  it('refuses to delete while the flag is off before any call reaches the port or a model', async () => {
    delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    const { service, port, reads, writes } = build({ pages: [[due(3)]] });

    await expect(
      service.sweep({ dryRun: false, now: NOW }),
    ).rejects.toMatchObject({ code: 'SUPPORT_RETENTION_SWEEP_DISABLED' });

    expect(port.calls).toEqual([]);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  it.each<[PortStep, boolean, PortStep[]]>([
    ['countUnscheduledThreads', false, []],
    ['listDueThreads', false, ['countUnscheduledThreads']],
    ['countMessagesOf', true, ['countUnscheduledThreads', 'listDueThreads']],
    [
      'deleteMessagesUpTo',
      false,
      ['countUnscheduledThreads', 'listDueThreads'],
    ],
    [
      'deleteThreadIfUnmoved',
      false,
      ['countUnscheduledThreads', 'listDueThreads', 'deleteMessagesUpTo'],
    ],
    [
      'deleteMessagesOf',
      false,
      [
        'countUnscheduledThreads',
        'listDueThreads',
        'deleteMessagesUpTo',
        'deleteThreadIfUnmoved',
      ],
    ],
  ])(
    'ends the sweep with the error of %s, runs no later call, and reaches no campaign row',
    async (step, dryRun, before) => {
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
      const { service, port, reads, writes } = build({
        pages: [[due(3)]],
        failOn: step,
      });

      await expect(service.sweep({ dryRun, now: NOW })).rejects.toThrow(
        new Error(`stand-in: ${step} failed`),
      );

      expect(port.calls.map((call) => call.step)).toEqual([...before, step]);
      expect(reads).toEqual([]);
      expect(writes).toEqual([]);
    },
  );

  /** A world whose rows hold what a member wrote, in every field that could. */
  function seedMemberTextWorld() {
    const fake = makeFakes();
    const member = oid();
    const open = oid();
    fake.missingOrders.push({ _id: oid(), user_id: open, status: 'pending' });
    const gone = fake.seedThread({
      channel_user_id: MEMBER_CONTACT,
      gogocash_user_id: member,
      retain_until: daysAgo(2),
    });
    const paused = fake.seedThread({
      channel_user_id: 'synthetic-paused-contact',
      gogocash_user_id: open,
      retain_until: daysAgo(3),
    });
    const live = fake.seedThread({ retain_until: daysAhead(5) });
    for (const thread of [gone, paused, live]) {
      fake.seedMessage({
        thread_id: thread._id,
        createdAt: daysAgo(800),
        body: MEMBER_TEXT,
        sender_display_name: MEMBER_NAME,
      });
      fake.seedMessage({
        thread_id: thread._id,
        createdAt: NOW,
        body: MEMBER_TEXT,
      });
    }
    return fake;
  }

  it('reads no field a member wrote: the thread page selects three fields, the message model is never read, only counted and deleted', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const fake = seedMemberTextWorld();

    await fake.service.sweep({ dryRun: true, now: NOW });
    await fake.service.sweep({ dryRun: false, now: NOW });

    const threadReads = fake.reads.filter((read) => read.model === 'threads');
    expect(threadReads.length).toBeGreaterThan(0);
    for (const read of threadReads) {
      expect(read.select).toEqual({
        _id: 1,
        gogocash_user_id: 1,
        retain_until: 1,
      });
    }
    expect(fake.reads.filter((read) => read.model === 'messages')).toEqual([]);
    const missing = fake.reads.filter((read) => read.model === 'missingOrders');
    expect(missing.length).toBeGreaterThan(0);
    for (const read of missing) expect(read.select).toEqual({ user_id: 1 });
  });

  it('logs nothing at any level and writes nothing to a stream, with a member text in the store, in a dry run, a deleting run, a refused run and a failing run', async () => {
    const fake = seedMemberTextWorld();
    const failing = new ScriptedPort({
      pages: [[due(3)]],
      failOn: 'deleteMessagesUpTo',
    });
    const failingService = new SupportRetentionService(
      Object.assign(failing, {
        // The failing store's own error carries the member's words.
        deleteMessagesUpTo: async () => {
          throw Object.assign(new Error(`duplicate ${MEMBER_TEXT}`), {
            cause: new Error(`${MEMBER_NAME} ${MEMBER_CONTACT}`),
          });
        },
      }),
      new MongoSupportInboxMemberRecordsAdapter(
        fakeModel('missingOrders', [], [], {}) as never,
        undefined as never,
        undefined as never,
      ),
      new MongoSupportCampaignInboxPurgeAdapter(
        fakeModel('items', [], [], {}) as never,
        fakeModel('cursors', [], [], {}) as never,
      ),
    );
    const logs = captureEveryLog();
    try {
      delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
      await fake.service.sweep({ dryRun: true, now: NOW });
      await fake.service
        .sweep({ dryRun: false, now: NOW })
        .catch(() => undefined);
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
      await fake.service.sweep({ dryRun: false, now: NOW });
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
      await failingService
        .sweep({ dryRun: false, now: NOW })
        .catch(() => undefined);

      expect(logs.calls).toEqual([]);
      expect(logs.writes).toEqual([]);
      const dump = logs.dump();
      for (const text of [MEMBER_TEXT, MEMBER_NAME, MEMBER_CONTACT]) {
        expect(dump).not.toContain(text);
      }
    } finally {
      logs.restore();
    }
  });
});

describe('SupportRetentionCron', () => {
  const previous = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  function build() {
    const report: SupportRetentionReport = {
      mode: 'apply',
      threads_due: 2,
      threads_paused_open_dispute: 0,
      threads_deleted: 2,
      threads_kept_new_activity: 0,
      threads_unscheduled: 5,
      messages_deleted: 9,
      campaign_inbox_items_deleted: 1,
      campaign_inbox_cursors_deleted: 0,
      truncated: false,
    };
    const retention = { sweep: jest.fn().mockResolvedValue(report) };
    return {
      cron: new SupportRetentionCron(retention as never),
      retention,
    };
  }

  it('runs daily at 03:30 Asia/Bangkok and opens with the legacy cron gate', () => {
    const source = readFileSync(
      join(__dirname, 'support-retention.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 30 3 * * *', { timeZone: 'Asia/Bangkok' })",
    );
    expect(source).toMatch(
      /async run\(\): Promise<void> \{\s*if \(!isLegacyCronEnabled\(\)\) return;/,
    );
  });

  it('does nothing while the flag is off (the default)', async () => {
    delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    const { cron, retention } = build();
    await cron.run();
    expect(retention.sweep).not.toHaveBeenCalled();
  });

  it('does nothing on a stack that does not own crons', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    process.env.CRON_ENABLED = 'false';
    const { cron, retention } = build();
    await cron.run();
    expect(retention.sweep).not.toHaveBeenCalled();
  });

  it('sweeps for real with the flag on and logs counts only', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    delete process.env.CRON_ENABLED;
    const { cron, retention } = build();
    await cron.run();
    expect(retention.sweep).toHaveBeenCalledWith({ dryRun: false });
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toContain('support.retention_sweep');
    expect(line).toContain('threads_deleted=2');
    expect(line).toContain('messages_deleted=9');
  });

  it('never throws: a failed sweep logs its error name only', async () => {
    process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    const { cron, retention } = build();
    retention.sweep.mockRejectedValueOnce(
      Object.assign(new Error('secret member text'), { name: 'MongoError' }),
    );
    await expect(cron.run()).resolves.toBeUndefined();
    const line = String(error.mock.calls[0]?.[0]);
    expect(line).toContain('MongoError');
    expect(line).not.toContain('secret member text');
  });
});

describe('support-retention-sweep CLI options', () => {
  it('is a dry run unless --apply is passed, and --dry-run always wins', () => {
    expect(parseSupportRetentionSweepOptions([])).toEqual({ apply: false });
    expect(parseSupportRetentionSweepOptions(['--apply'])).toEqual({
      apply: true,
    });
    expect(parseSupportRetentionSweepOptions(['--apply', '--dry-run'])).toEqual(
      { apply: false },
    );
  });

  it('--apply keeps the per-run caps of the daily cron', () => {
    expect(supportRetentionSweepRunOptions({ apply: true })).toEqual({
      dryRun: false,
    });
  });

  it('the Gate 2 dry run reports the whole "GoGoCash updates" backlog, past the per-run cap', async () => {
    // Above the 50,000-row per-run cap: the owner signs off on the full
    // totals, so the dry run must not stop at the cap.
    const backlog = 50_001;
    const fake = makeFakes();
    const oldest = daysAgo(400).getTime();
    for (let i = 0; i < backlog; i += 1) {
      fake.seedItem(new Date(oldest - i * 1000));
    }
    fake.seedCursor({ read_through_at: daysAgo(500), updatedAt: daysAgo(400) });
    const before = fake.snapshot();

    const report = await fake.service.sweep({
      ...supportRetentionSweepRunOptions({ apply: false }),
      now: NOW,
    });

    expect(report).toMatchObject({
      mode: 'dry_run',
      campaign_inbox_items_deleted: backlog,
      campaign_inbox_cursors_deleted: 1,
      truncated: false,
    });
    expect(fake.snapshot()).toBe(before);
  });
});

/* -------------------------------------------------------------------------- */
/* In-memory Mongo fakes                                                       */
/* -------------------------------------------------------------------------- */

function comparable(value: unknown): unknown {
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return String(value);
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (b === null) return a === null || a === undefined;
  return comparable(a) === comparable(b);
}

function isOperatorObject(value: unknown): value is Row {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId) &&
    !Array.isArray(value) &&
    Object.keys(value as Row).some((key) => key.startsWith('$'))
  );
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return same(value, condition);
  return Object.entries(condition).every(([op, arg]) => {
    const present = value !== undefined && value !== null;
    const left = comparable(value) as number;
    const right = comparable(arg) as number;
    switch (op) {
      case '$in':
        return (arg as unknown[]).some((item) => same(value, item));
      case '$ne':
        return !same(value, arg);
      case '$gt':
        return present && left > right;
      case '$lt':
        return present && left < right;
      case '$lte':
        return present && left <= right;
      case '$exists':
        return (value !== undefined) === Boolean(arg);
      default:
        throw new Error(`fake: unsupported operator ${op}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    return matchesCondition(row[key], condition);
  });
}

function sortRows(rows: Row[], sort: Record<string, 1 | -1>): Row[] {
  return [...rows].sort((a, b) => {
    for (const [key, dir] of Object.entries(sort)) {
      const left = comparable(a[key]) as number | string;
      const right = comparable(b[key]) as number | string;
      if (left < right) return -dir;
      if (left > right) return dir;
    }
    return 0;
  });
}

type Write = { op: string; ref: string; filter: Row };

/** One `find` the sweep sent: which model, its filter, and what it selected. */
type Read = {
  model: string;
  filter: Row;
  select: Record<string, unknown> | undefined;
};

type FakeHooks = {
  afterMessageDelete?: () => void;
  /** Runs once, after the next cursor page read. */
  afterCursorFind?: () => void;
};

function fakeModel(
  name: string,
  store: Row[],
  writes: Write[],
  hooks: FakeHooks,
  reads: Read[] = [],
) {
  const query = (filter: Row) => {
    let sortSpec: Record<string, 1 | -1> | undefined;
    let limitN: number | undefined;
    let selected: Record<string, unknown> | undefined;
    const run = async () => {
      reads.push({ model: name, filter, select: selected });
      let rows = store.filter((row) => matches(row, filter));
      if (sortSpec) rows = sortRows(rows, sortSpec);
      if (limitN !== undefined) rows = rows.slice(0, limitN);
      const out = rows.map((row) => ({ ...row }));
      if (name === 'cursors') {
        const hook = hooks.afterCursorFind;
        hooks.afterCursorFind = undefined;
        hook?.();
      }
      return out;
    };
    const chain = {
      sort(spec: Record<string, 1 | -1>) {
        sortSpec = spec;
        return chain;
      },
      limit(n: number) {
        limitN = n;
        return chain;
      },
      select(spec?: Record<string, unknown>) {
        selected = spec;
        return chain;
      },
      lean: run,
      then<T>(resolve: (rows: Row[]) => T, reject?: (e: unknown) => T) {
        return run().then(resolve, reject);
      },
    };
    return chain;
  };
  const refOf = (filter: Row) =>
    String(filter._id ?? filter.thread_id ?? 'many');
  return {
    find: (filter: Row = {}) => query(filter),
    countDocuments: async (filter: Row = {}, opts?: { limit?: number }) => {
      // Like the server: countDocuments sends `limit` as a `$limit` stage,
      // which must be a positive 64-bit integer (Infinity is refused).
      if (
        opts?.limit !== undefined &&
        !(Number.isSafeInteger(opts.limit) && opts.limit > 0)
      ) {
        throw new Error(`fake: invalid $limit ${String(opts.limit)}`);
      }
      const n = store.filter((row) => matches(row, filter)).length;
      return opts?.limit ? Math.min(n, opts.limit) : n;
    },
    deleteMany: async (filter: Row = {}) => {
      const keep = store.filter((row) => !matches(row, filter));
      const deletedCount = store.length - keep.length;
      store.splice(0, store.length, ...keep);
      writes.push({ op: `${name}.deleteMany`, ref: refOf(filter), filter });
      if (name === 'messages') {
        const hook = hooks.afterMessageDelete;
        hooks.afterMessageDelete = undefined;
        hook?.();
      }
      return { deletedCount };
    },
    deleteOne: async (filter: Row = {}) => {
      const index = store.findIndex((row) => matches(row, filter));
      writes.push({ op: `${name}.deleteOne`, ref: refOf(filter), filter });
      if (index < 0) return { deletedCount: 0 };
      store.splice(index, 1);
      return { deletedCount: 1 };
    },
  };
}

function makeFakes() {
  const threads: Row[] = [];
  const messages: Row[] = [];
  const missingOrders: Row[] = [];
  const items: Row[] = [];
  const cursors: Row[] = [];
  const writes: Write[] = [];
  const reads: Read[] = [];
  const hooks: FakeHooks = {};

  const service = new SupportRetentionService(
    new MongoSupportRetentionAdapter(
      fakeModel('threads', threads, writes, hooks, reads) as never,
      fakeModel('messages', messages, writes, hooks, reads) as never,
    ),
    new MongoSupportInboxMemberRecordsAdapter(
      fakeModel('missingOrders', missingOrders, writes, hooks, reads) as never,
      undefined as never,
      undefined as never,
    ),
    new MongoSupportCampaignInboxPurgeAdapter(
      fakeModel('items', items, writes, hooks, reads) as never,
      fakeModel('cursors', cursors, writes, hooks, reads) as never,
    ),
  );

  const seedThread = (over: Row = {}) => {
    const row: Row = {
      _id: oid(),
      channel: 'line_oa',
      channel_user_id: `U-${String(oid())}`,
      gogocash_user_id: null,
      status: 'closed',
      ...over,
    };
    threads.push(row);
    return row;
  };
  const seedMessage = (over: Row) => {
    const row: Row = {
      _id: oid(),
      direction: 'inbound',
      body: 'member text',
      ...over,
    };
    messages.push(row);
    return row;
  };
  const seedItem = (createdAt: Date) => {
    const row: Row = {
      _id: idAt(createdAt),
      user_id: oid(),
      campaign_id: oid(),
      created_at: createdAt,
    };
    items.push(row);
    return row;
  };
  const seedCursor = (over: Row) => {
    const row: Row = { _id: oid(), user_id: oid(), ...over };
    cursors.push(row);
    return row;
  };
  const snapshot = () =>
    JSON.stringify({ threads, messages, missingOrders, items, cursors });

  return {
    service,
    threads,
    messages,
    missingOrders,
    items,
    cursors,
    writes,
    reads,
    hooks,
    seedThread,
    seedMessage,
    seedItem,
    seedCursor,
    snapshot,
  };
}
