import { Types } from 'mongoose';

import { MongoTrackingLinksAdapter } from './tracking-links.mongo.adapter';
import type { TrackingLinkCriteria } from './tracking-links.port';

/**
 * #6402 Part 31: what `MongoTrackingLinksAdapter` sends, call for call, as
 * `TrackingLinksService` sent it before the move: each model call, its filter
 * (every id an ObjectId, the parts in the service's order), its chain with
 * each step's arguments and its `.exec()`, read off stand-ins that record
 * them. The page and the count started together reach `exec` in the order
 * they were started. Ids leave as text; a model's error reaches the caller
 * unchanged.
 */
type Step = { step: string; args: unknown[] };
type Call = { model: string; method: string; args: unknown[]; chain: Step[] };

function recordingModels(answers: {
  links?: unknown;
  count?: number;
  offers?: unknown;
  error?: Error;
}) {
  const calls: Call[] = [];
  const execs: string[] = [];
  const query = (call: Call, answer: unknown) => {
    const chain: Record<string, unknown> = {};
    for (const step of [
      'populate',
      'sort',
      'skip',
      'limit',
      'select',
      'lean',
    ]) {
      chain[step] = (...args: unknown[]) => {
        call.chain.push({ step, args });
        return chain;
      };
    }
    chain.exec = () => {
      call.chain.push({ step: 'exec', args: [] });
      execs.push(`${call.model}.${call.method}`);
      return answers.error
        ? Promise.reject(answers.error)
        : Promise.resolve(answer);
    };
    return chain;
  };
  const made =
    (model: string, method: string, answer: unknown) =>
    (...args: unknown[]) => {
      const call = { model, method, args, chain: [] as Step[] };
      calls.push(call);
      return query(call, answer);
    };
  return {
    links: {
      find: made('Deeplink', 'find', answers.links ?? []),
      countDocuments: made('Deeplink', 'countDocuments', answers.count ?? 0),
    },
    offers: { find: made('Offer', 'find', answers.offers ?? []) },
    calls,
    execs,
  };
}

const hex = (n: number) => `66a2${String(n).padStart(20, '0')}`;
const ALL: TrackingLinkCriteria = {
  memberId: null,
  search: null,
  scopeMemberIds: null,
};
const EVERY_PART: TrackingLinkCriteria = {
  memberId: hex(1),
  search: {
    source: 'optimise',
    memberId: hex(2),
    emailMemberIds: [hex(3), hex(4)],
  },
  scopeMemberIds: [hex(5)],
};
const oid = (n: number) => new Types.ObjectId(hex(n));

/** A filter's ids as ObjectId instances, checked one by one. */
function idsIn(value: unknown): unknown[] {
  if (value instanceof Types.ObjectId) return [value];
  if (Array.isArray(value)) return value.flatMap(idsIn);
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(idsIn);
  }
  return [];
}

describe('MongoTrackingLinksAdapter call shapes (#6402 Part 31)', () => {
  it('reads a page with no criterion as find({}) with the populate, sort, skip, limit and lean of today, run by exec', async () => {
    const m = recordingModels({});
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    await adapter.listLinks(ALL, 1, 20);
    expect(m.calls).toEqual([
      {
        model: 'Deeplink',
        method: 'find',
        args: [{}],
        chain: [
          { step: 'populate', args: ['user_id', 'email'] },
          { step: 'sort', args: [{ updatedAt: -1 }] },
          { step: 'skip', args: [0] },
          { step: 'limit', args: [20] },
          { step: 'lean', args: [] },
          { step: 'exec', args: [] },
        ],
      },
    ]);
  });

  it('skips (page - 1) * limit rows', async () => {
    const m = recordingModels({});
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    await adapter.listLinks(ALL, 3, 7);
    expect(m.calls[0].chain.slice(2, 4)).toEqual([
      { step: 'skip', args: [14] },
      { step: 'limit', args: [7] },
    ]);
  });

  it("builds today's filter from every part of the criteria, in the service's order, each id an ObjectId", async () => {
    const m = recordingModels({});
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    await adapter.listLinks(EVERY_PART, 1, 20);
    await adapter.countLinks(EVERY_PART);
    const expected = {
      $and: [
        { user_id: oid(1) },
        {
          $or: [
            { source: 'optimise' },
            { user_id: oid(2) },
            { user_id: { $in: [oid(3), oid(4)] } },
          ],
        },
        { user_id: { $in: [oid(5)] } },
      ],
    };
    for (const call of m.calls) {
      expect(call.args).toEqual([expected]);
      const ids = idsIn(call.args[0]);
      expect(ids).toHaveLength(5);
      for (const id of ids) expect(id).toBeInstanceOf(Types.ObjectId);
    }
    expect(m.calls.map((c) => `${c.model}.${c.method}`)).toEqual([
      'Deeplink.find',
      'Deeplink.countDocuments',
    ]);
    expect(m.calls[1].chain).toEqual([{ step: 'exec', args: [] }]);
  });

  it('leaves out each part that is not set: no member branch, no email branch for an empty list, and an empty scope as $in []', async () => {
    const m = recordingModels({});
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    await adapter.countLinks({
      memberId: null,
      search: { source: 'x', memberId: null, emailMemberIds: [] },
      scopeMemberIds: [],
    });
    expect(m.calls[0].args).toEqual([
      { $and: [{ $or: [{ source: 'x' }] }, { user_id: { $in: [] } }] },
    ]);
    await adapter.countLinks({ ...ALL, memberId: hex(9) });
    expect(m.calls[1].args).toEqual([{ $and: [{ user_id: oid(9) }] }]);
  });

  it('starts the page and the count, started together, in the order the caller started them', async () => {
    const m = recordingModels({ count: 3 });
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    const [rows, total] = await Promise.all([
      adapter.listLinks(ALL, 1, 20),
      adapter.countLinks(ALL),
    ]);
    expect(rows).toEqual([]);
    expect(total).toBe(3);
    expect(m.execs).toEqual(['Deeplink.find', 'Deeplink.countDocuments']);
  });

  it("reads the offer names as find({ offer_id: { $in } }) with today's select and lean, run by exec", async () => {
    const m = recordingModels({});
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    const ids = [5001, 5002];
    await adapter.offerNames(ids);
    expect(m.calls).toEqual([
      {
        model: 'Offer',
        method: 'find',
        args: [{ offer_id: { $in: [5001, 5002] } }],
        chain: [
          { step: 'select', args: ['offer_id offer_name'] },
          { step: 'lean', args: [] },
          { step: 'exec', args: [] },
        ],
      },
    ]);
    const filter = m.calls[0].args[0] as { offer_id: { $in: unknown } };
    expect(filter.offer_id.$in).not.toBe(ids);
  });

  it("hands rows over with every id as text, a populated member's included, and everything else as given", async () => {
    const clicked = new Date('2026-11-10T00:00:00.000Z');
    const m = recordingModels({
      links: [
        {
          _id: oid(10),
          user_id: { _id: oid(1), email: 'synthetic-1@example.invalid' },
          offer_id: 5001,
          click_date: [clicked],
        },
        { _id: oid(11), user_id: null, source: 'involve' },
      ],
      offers: [{ _id: oid(20), offer_id: 5001, offer_name: 'Synthetic' }],
    });
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    expect(await adapter.listLinks(ALL, 1, 20)).toEqual([
      {
        _id: hex(10),
        user_id: { _id: hex(1), email: 'synthetic-1@example.invalid' },
        offer_id: 5001,
        click_date: [clicked],
      },
      { _id: hex(11), user_id: null, source: 'involve' },
    ]);
    expect(await adapter.offerNames([5001])).toEqual([
      { _id: hex(20), offer_id: 5001, offer_name: 'Synthetic' },
    ]);
  });

  it("lets each call's error through unchanged", async () => {
    const down = new Error('the store is down');
    const m = recordingModels({ error: down });
    const adapter = new MongoTrackingLinksAdapter(
      m.links as never,
      m.offers as never,
    );
    await expect(adapter.listLinks(ALL, 1, 20)).rejects.toBe(down);
    await expect(adapter.countLinks(ALL)).rejects.toBe(down);
    await expect(adapter.offerNames([5001])).rejects.toBe(down);
  });
});
