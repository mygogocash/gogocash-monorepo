import { Types } from 'mongoose';

import { MongoAdminSessionAdapter } from './admin-session.mongo.adapter';

/**
 * #6402 Part 16: the calls `MongoAdminSessionAdapter` sends, on stand-ins that
 * keep each call and chain step, in CI. Arguments are compared as JSON text,
 * so their key order is the one the service sent before the move; ids are
 * checked by type and value, dates by value. The contract pins what the calls
 * answer; the recorded suite pins the commands on a real server.
 */
const ADMIN = '507f1f77bcf86cd799439011';
const CHAIN = '16c0cccc-0000-4000-8000-000000000001';
const JTI = '16a0aaaa-0000-4000-8000-000000000001';
const NEXT_JTI = '16a0aaaa-0000-4000-8000-000000000002';
const EXPIRES = new Date('2099-11-30T05:00:00.000Z');
const NEXT_EXPIRES = new Date('2099-12-07T05:00:00.000Z');
const NOW = new Date('2099-11-23T05:00:00.000Z');

type Call = { method: string; args: unknown[]; steps: string[] };

/** A model stand-in: every call answers a chain that logs its steps and settles as `answer` says. */
function standIn(answer: () => Promise<unknown> = () => Promise.resolve(null)) {
  const calls: Call[] = [];
  const model = new Proxy(
    {},
    {
      get: (_target, method) => {
        return (...args: unknown[]) => {
          const call: Call = { method: String(method), args, steps: [] };
          calls.push(call);
          if (method === 'create') return answer();
          const query: Record<string, unknown> = {
            exec: () => {
              call.steps.push('exec');
              return answer();
            },
          };
          for (const step of ['select', 'sort', 'skip', 'limit', 'lean']) {
            query[step] = (...stepArgs: unknown[]) => {
              call.steps.push(
                stepArgs.length ? `${step}:${JSON.stringify(stepArgs)}` : step,
              );
              return query;
            };
          }
          return query;
        };
      },
    },
  );
  return { model, calls };
}

const text = (value: unknown) => JSON.stringify(value);
const oid = (hex: string) => new Types.ObjectId(hex);

function adapterOver(
  admins = standIn(),
  chains = standIn(),
): {
  adapter: MongoAdminSessionAdapter;
  admins: ReturnType<typeof standIn>;
  chains: ReturnType<typeof standIn>;
} {
  return {
    adapter: new MongoAdminSessionAdapter(
      admins.model as never,
      chains.model as never,
    ),
    admins,
    chains,
  };
}

function expectObjectIdAt(value: unknown, hex: string) {
  expect(value).toBeInstanceOf(Types.ObjectId);
  expect((value as Types.ObjectId).toHexString()).toBe(hex);
}

describe('MongoAdminSessionAdapter calls (#6402 Part 16)', () => {
  describe('findAdminById', () => {
    it('reads one admin by its ObjectId, lean, with no projection or options', async () => {
      const { adapter, admins } = adapterOver();
      await adapter.findAdminById(ADMIN);
      expect(admins.calls).toHaveLength(1);
      const [call] = admins.calls;
      expect(call.method).toBe('findOne');
      expect(call.args).toHaveLength(1);
      expect(text(call.args)).toBe(text([{ _id: oid(ADMIN) }]));
      expectObjectIdAt((call.args[0] as { _id: unknown })._id, ADMIN);
      expect(call.steps).toEqual(['lean', 'exec']);
    });

    it('answers the token fields only, the id as text, never a stored secret', async () => {
      const { adapter } = adapterOver(
        standIn(() =>
          Promise.resolve({
            _id: oid(ADMIN),
            email: 'admin@example.invalid',
            username: 'Synthetic Admin',
            role: 'superadmin',
            session_version: 3,
            password: 'not-a-password-hash',
            scope: { kind: 'hq' },
          }),
        ),
      );
      await expect(adapter.findAdminById(ADMIN)).resolves.toStrictEqual({
        _id: ADMIN,
        email: 'admin@example.invalid',
        username: 'Synthetic Admin',
        role: 'superadmin',
        session_version: 3,
      });
    });

    it('answers null for no admin', async () => {
      const { adapter } = adapterOver();
      await expect(adapter.findAdminById(ADMIN)).resolves.toBeNull();
    });

    it('throws before sending anything for an id that is not 24 hex digits', async () => {
      const { adapter, admins } = adapterOver();
      await expect(adapter.findAdminById('recorder-admin')).rejects.toThrow();
      expect(admins.calls).toEqual([]);
    });
  });

  describe('bumpSessionVersion', () => {
    it('matches version 0 as a stored 0 or no version at all', async () => {
      const { adapter, admins } = adapterOver(
        standIn(() =>
          Promise.resolve({
            acknowledged: true,
            matchedCount: 1,
            modifiedCount: 1,
            upsertedCount: 0,
            upsertedId: null,
          }),
        ),
      );
      await expect(adapter.bumpSessionVersion(ADMIN, 0)).resolves.toStrictEqual(
        { acknowledged: true, matchedCount: 1, modifiedCount: 1 },
      );
      const [call] = admins.calls;
      expect(call.method).toBe('updateOne');
      expect(call.args).toHaveLength(2);
      expect(text(call.args)).toBe(
        text([
          {
            _id: oid(ADMIN),
            $or: [
              { session_version: 0 },
              { session_version: { $exists: false } },
            ],
          },
          { $inc: { session_version: 1 } },
        ]),
      );
      expectObjectIdAt((call.args[0] as { _id: unknown })._id, ADMIN);
      expect(call.steps).toEqual(['exec']);
    });

    it('matches any other version by that value alone', async () => {
      const { adapter, admins } = adapterOver(
        standIn(() =>
          Promise.resolve({
            acknowledged: true,
            matchedCount: 0,
            modifiedCount: 0,
          }),
        ),
      );
      await adapter.bumpSessionVersion(ADMIN, 3);
      expect(text(admins.calls[0].args)).toBe(
        text([
          { _id: oid(ADMIN), session_version: 3 },
          { $inc: { session_version: 1 } },
        ]),
      );
    });

    it('answers the write as the store judged it, whatever it says', async () => {
      const { adapter } = adapterOver(
        standIn(() => Promise.resolve({ acknowledged: false })),
      );
      await expect(adapter.bumpSessionVersion(ADMIN, 3)).resolves.toEqual({
        acknowledged: false,
        matchedCount: undefined,
        modifiedCount: undefined,
      });
    });
  });

  describe('startChain', () => {
    it('creates the chain through the model, live, in the fields the service stored', async () => {
      const { adapter, chains } = adapterOver(undefined, standIn());
      await expect(
        adapter.startChain({
          adminId: ADMIN,
          chainId: CHAIN,
          channel: 'web',
          currentJti: JTI,
          expiresAt: EXPIRES,
        }),
      ).resolves.toBeUndefined();
      expect(chains.calls).toHaveLength(1);
      const [call] = chains.calls;
      expect(call.method).toBe('create');
      expect(call.args).toHaveLength(1);
      expect(text(call.args)).toBe(
        text([
          {
            admin_id: oid(ADMIN),
            chain_id: CHAIN,
            session_channel: 'web',
            current_jti: JTI,
            revoked_at: null,
            expires_at: EXPIRES,
          },
        ]),
      );
      expectObjectIdAt((call.args[0] as { admin_id: unknown }).admin_id, ADMIN);
    });
  });

  describe('adoptChain', () => {
    const adoption = {
      adminId: ADMIN,
      chainId: CHAIN,
      channel: 'web' as const,
      currentJti: JTI,
      expiresAt: EXPIRES,
    };

    it('upserts on the chain id alone, inserting a live chain only', async () => {
      const { adapter, chains } = adapterOver(
        undefined,
        standIn(() => Promise.resolve({ upsertedCount: 1, matchedCount: 0 })),
      );
      await expect(adapter.adoptChain(adoption)).resolves.toBe('adopted');
      const [call] = chains.calls;
      expect(call.method).toBe('updateOne');
      expect(text(call.args)).toBe(
        text([
          { chain_id: CHAIN },
          {
            $setOnInsert: {
              admin_id: oid(ADMIN),
              chain_id: CHAIN,
              session_channel: 'web',
              current_jti: JTI,
              revoked_at: null,
              expires_at: EXPIRES,
            },
          },
          { upsert: true },
        ]),
      );
      expectObjectIdAt(
        (call.args[1] as { $setOnInsert: { admin_id: unknown } }).$setOnInsert
          .admin_id,
        ADMIN,
      );
      expect(call.steps).toEqual(['exec']);
    });

    it('answers already_exists when the upsert matched a stored chain', async () => {
      const { adapter } = adapterOver(
        undefined,
        standIn(() => Promise.resolve({ upsertedCount: 0, matchedCount: 1 })),
      );
      await expect(adapter.adoptChain(adoption)).resolves.toBe(
        'already_exists',
      );
    });

    it('answers already_exists for a duplicate key (11000), the race a rival won', async () => {
      const { adapter } = adapterOver(
        undefined,
        standIn(() =>
          Promise.reject(
            Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
          ),
        ),
      );
      await expect(adapter.adoptChain(adoption)).resolves.toBe(
        'already_exists',
      );
    });

    it.each([
      ['an 11001', Object.assign(new Error('E11001'), { code: 11001 })],
      ['a store failure', new Error('store down')],
      ['a code that is text', Object.assign(new Error('x'), { code: '11000' })],
    ])('rethrows %s untouched', async (_name, failure) => {
      const { adapter } = adapterOver(
        undefined,
        standIn(() => Promise.reject(failure)),
      );
      await expect(adapter.adoptChain(adoption)).rejects.toBe(failure);
    });
  });

  describe('rotateChain', () => {
    const rotation = {
      adminId: ADMIN,
      chainId: CHAIN,
      channel: 'web' as const,
      presentedJti: JTI,
      nextJti: NEXT_JTI,
      nextExpiresAt: NEXT_EXPIRES,
      revokedAt: NOW,
    };

    it('sends one atomic pipeline update on the live chain, answering the row from before, with updatePipeline set', async () => {
      const { adapter, chains } = adapterOver();
      await expect(adapter.rotateChain(rotation)).resolves.toBeNull();
      expect(chains.calls).toHaveLength(1);
      const [call] = chains.calls;
      expect(call.method).toBe('findOneAndUpdate');
      const currentMatches = { $eq: ['$current_jti', JTI] };
      expect(text(call.args)).toBe(
        text([
          {
            chain_id: CHAIN,
            admin_id: oid(ADMIN),
            session_channel: 'web',
            revoked_at: null,
          },
          [
            {
              $set: {
                current_jti: {
                  $cond: [currentMatches, NEXT_JTI, '$current_jti'],
                },
                expires_at: {
                  $cond: [currentMatches, NEXT_EXPIRES, '$expires_at'],
                },
                revoked_at: {
                  $cond: [currentMatches, '$revoked_at', NOW],
                },
              },
            },
          ],
          { returnDocument: 'before', updatePipeline: true },
        ]),
      );
      expectObjectIdAt((call.args[0] as { admin_id: unknown }).admin_id, ADMIN);
      const set = (
        call.args[1] as Array<{ $set: Record<string, { $cond: unknown[] }> }>
      )[0].$set;
      expect(set.expires_at.$cond[1]).toBeInstanceOf(Date);
      expect(set.revoked_at.$cond[2]).toBeInstanceOf(Date);
      expect(call.steps).toEqual(['lean', 'exec']);
    });

    it('answers the chain from before as plain fields, the admin id as text', async () => {
      const { adapter } = adapterOver(
        undefined,
        standIn(() =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            admin_id: oid(ADMIN),
            chain_id: CHAIN,
            session_channel: 'web',
            current_jti: JTI,
            revoked_at: null,
            expires_at: EXPIRES,
            createdAt: NOW,
            updatedAt: NOW,
            __v: 0,
          }),
        ),
      );
      await expect(adapter.rotateChain(rotation)).resolves.toStrictEqual({
        admin_id: ADMIN,
        chain_id: CHAIN,
        session_channel: 'web',
        current_jti: JTI,
        revoked_at: null,
        expires_at: EXPIRES,
      });
    });
  });

  describe('revokeChain', () => {
    it("upserts the presented chain's end on its id, admin and channel", async () => {
      const { adapter, chains } = adapterOver();
      await expect(
        adapter.revokeChain({
          adminId: ADMIN,
          chainId: CHAIN,
          channel: 'web',
          presentedJti: JTI,
          expiresAt: EXPIRES,
          revokedAt: NOW,
        }),
      ).resolves.toBeUndefined();
      const [call] = chains.calls;
      expect(call.method).toBe('updateOne');
      expect(text(call.args)).toBe(
        text([
          { chain_id: CHAIN, admin_id: oid(ADMIN), session_channel: 'web' },
          {
            $setOnInsert: {
              admin_id: oid(ADMIN),
              chain_id: CHAIN,
              session_channel: 'web',
              current_jti: JTI,
              expires_at: EXPIRES,
            },
            $set: { revoked_at: NOW },
          },
          { upsert: true },
        ]),
      );
      const [filter, update] = call.args as [
        { admin_id: unknown },
        { $setOnInsert: { admin_id: unknown } },
      ];
      expectObjectIdAt(filter.admin_id, ADMIN);
      expectObjectIdAt(update.$setOnInsert.admin_id, ADMIN);
      expect(call.steps).toEqual(['exec']);
    });
  });
});
