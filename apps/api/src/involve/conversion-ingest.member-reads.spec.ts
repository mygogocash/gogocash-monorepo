import 'reflect-metadata';
import { OPTIONAL_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { ConversionIngestPort } from './conversion-ingest.port';
import { ConversionIngestService } from './conversion-ingest.service';
import { NO_CLICK_MEMBER_PROJECTION } from './no-click-acceptance';

/**
 * #6466 Part 8: the five member reads of ConversionIngestService (the
 * no-click liveness read, the two merge-link reads, the market stamp and the
 * claim-attach member) go through UserReadPort. Nest injects the port and
 * will not boot without it; a construction by position that passes none
 * reads through the Mongo adapter over the User model it was given, with the
 * arguments main sent.
 */

const MEMBER = '6466000000000000000008c1';
const KEPT = '6466000000000000000008c2';
const OTHER = '6466000000000000000008c3';

type Methods = Record<string, (...args: unknown[]) => Promise<unknown>>;

const usersStub = () => ({
  findLivenessById: jest.fn(async (_id: unknown): Promise<unknown> => null),
  findMergeLinkById: jest.fn(async (_id: unknown): Promise<unknown> => null),
  findConversionOwnerMarketById: jest.fn(
    async (_id: unknown): Promise<unknown> => null,
  ),
  findClaimAttachMemberById: jest.fn(
    async (_id: unknown): Promise<unknown> => null,
  ),
});
type UsersStub = ReturnType<typeof usersStub>;

/** A User model that fails the test if the service reads it round the port. */
const userModelOffLimits = () => ({
  findById: jest.fn(() => {
    throw new Error('the service read users without the port');
  }),
});

/** The pull's own word on a tagged order, as acceptsNoClickOrder takes it. */
const noClickInput = (claimedUserId: string | null = MEMBER) => ({
  source: 'involve',
  lifecycleOptions: { adapter: 'authoritative_pull', authoritative: true },
  claimedUserId,
  conversionStatus: 'pending',
  stored: null,
});

const SWITCH = 'PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED';

describe('ConversionIngestService member reads (#6466 Part 8)', () => {
  let savedSwitch: string | undefined;

  beforeEach(() => {
    savedSwitch = process.env[SWITCH];
    process.env[SWITCH] = '1';
  });

  afterEach(() => {
    if (savedSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = savedSwitch;
  });

  it('injects UserReadPort (not @Optional()) before TransactionPort', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      ConversionIngestService,
    ) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      ConversionIngestService,
    ) ?? []) as number[];
    const userReadIndex = types.indexOf(UserReadPort);
    expect(userReadIndex).toBe(types.length - 2);
    expect(optional).not.toContain(userReadIndex);
  });

  it('refuses to resolve without a UserReadPort, naming it', async () => {
    // A mocker that answers undefined for the port lets Nest throw its own
    // "can't resolve" error; every other dependency gets an empty stand-in.
    await expect(
      Test.createTestingModule({ providers: [ConversionIngestService] })
        .useMocker((token) => (token === UserReadPort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/UserReadPort/);
  });

  describe('resolved by Nest on a stub UserReadPort: each read asks the port', () => {
    async function resolve(users: UsersStub) {
      const userModel = userModelOffLimits();
      const moduleRef = await Test.createTestingModule({
        providers: [
          ConversionIngestService,
          { provide: ConversionIngestPort, useValue: {} },
          { provide: getModelToken(Offer.name), useValue: { who: 'offer' } },
          {
            provide: getModelToken(Conversion.name),
            useValue: { who: 'conversion' },
          },
          { provide: getModelToken(User.name), useValue: userModel },
          { provide: UserReadPort, useValue: users },
        ],
      }).compile();
      return {
        moduleRef,
        userModel,
        service: moduleRef.get(ConversionIngestService) as unknown as Methods,
      };
    }

    /** Only `method` was asked, `times` times, and the model was never read. */
    const expectOnly = (
      users: UsersStub,
      userModel: { findById: jest.Mock },
      method: keyof UsersStub,
      times: number,
    ): void => {
      expect(users[method]).toHaveBeenCalledTimes(times);
      for (const other of Object.keys(users) as (keyof UsersStub)[]) {
        if (other !== method) expect(users[other]).not.toHaveBeenCalled();
      }
      expect(userModel.findById).not.toHaveBeenCalled();
    };

    const asHex = (value: unknown): string => {
      expect(value).toBeInstanceOf(Types.ObjectId);
      return (value as Types.ObjectId).toHexString();
    };

    it.each<[string, unknown, boolean]>([
      ['a live member', { _id: new Types.ObjectId(MEMBER) }, true],
      ['no member', null, false],
      [
        'a disabled member',
        { _id: new Types.ObjectId(MEMBER), disabled: true },
        false,
      ],
      [
        'a member who asked to be deleted',
        {
          _id: new Types.ObjectId(MEMBER),
          deletion_requested_at: new Date('2026-11-30T00:00:00.000Z'),
        },
        false,
      ],
      [
        'a merged member',
        {
          _id: new Types.ObjectId(MEMBER),
          merged_into_user_id: new Types.ObjectId(KEPT),
        },
        false,
      ],
    ])(
      'acceptsNoClickOrder asks the port once for the liveness of the tagged member, by ObjectId, and answers from %s',
      async (_label, row, accepted) => {
        const users = usersStub();
        users.findLivenessById.mockResolvedValue(row);
        const { moduleRef, userModel, service } = await resolve(users);
        try {
          await expect(
            service.acceptsNoClickOrder(noClickInput()),
          ).resolves.toBe(accepted);
          expectOnly(users, userModel, 'findLivenessById', 1);
          expect(users.findLivenessById.mock.calls[0]).toHaveLength(1);
          expect(asHex(users.findLivenessById.mock.calls[0][0])).toBe(MEMBER);
        } finally {
          await moduleRef.close();
        }
      },
    );

    it('acceptsNoClickOrder asks the port nothing while the switch is off', async () => {
      delete process.env[SWITCH];
      const users = usersStub();
      const { moduleRef, userModel, service } = await resolve(users);
      try {
        await expect(service.acceptsNoClickOrder(noClickInput())).resolves.toBe(
          false,
        );
        expect(users.findLivenessById).not.toHaveBeenCalled();
        expect(userModel.findById).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('forwardMergedOwner follows the merge chain through the port, one step per account', async () => {
      const users = usersStub();
      users.findMergeLinkById.mockImplementation(async (...args: unknown[]) => {
        const id = asHex(args[0]);
        if (id === MEMBER) {
          return {
            _id: new Types.ObjectId(MEMBER),
            merged_into_user_id: new Types.ObjectId(KEPT),
          };
        }
        if (id === KEPT) return { _id: new Types.ObjectId(KEPT) };
        return null;
      });
      const { moduleRef, userModel, service } = await resolve(users);
      try {
        const forwarded = (await service.forwardMergedOwner({
          conversion_id: 'order-1',
          user_id: new Types.ObjectId(MEMBER),
        })) as { user_id: unknown; merged_from_user_id: unknown };

        expect(asHex(forwarded.user_id)).toBe(KEPT);
        expect(asHex(forwarded.merged_from_user_id)).toBe(MEMBER);
        expectOnly(users, userModel, 'findMergeLinkById', 2);
        expect(
          users.findMergeLinkById.mock.calls.map((call) => asHex(call[0])),
        ).toEqual([MEMBER, KEPT]);
      } finally {
        await moduleRef.close();
      }
    });

    it('forwardMergedOwner keeps an owner who was never merged, after one read', async () => {
      const users = usersStub();
      users.findMergeLinkById.mockResolvedValue({
        _id: new Types.ObjectId(MEMBER),
      });
      const { moduleRef, userModel, service } = await resolve(users);
      try {
        const row = {
          conversion_id: 'order-1',
          user_id: new Types.ObjectId(MEMBER),
        };
        await expect(service.forwardMergedOwner(row)).resolves.toBe(row);
        expectOnly(users, userModel, 'findMergeLinkById', 1);
      } finally {
        await moduleRef.close();
      }
    });

    it.each<[string, string, string, boolean]>([
      ['the closed account and the kept one', MEMBER, KEPT, true],
      ['the kept account and the closed one', KEPT, MEMBER, true],
      ['two members with no merge between them', KEPT, OTHER, false],
    ])(
      'sameMemberAfterMerges reads both chains through the port: %s',
      async (_label, claimed, stored, same) => {
        const users = usersStub();
        users.findMergeLinkById.mockImplementation(
          async (...args: unknown[]) => {
            const id = asHex(args[0]);
            if (id === MEMBER) {
              return {
                _id: new Types.ObjectId(MEMBER),
                merged_into_user_id: new Types.ObjectId(KEPT),
              };
            }
            return { _id: new Types.ObjectId(id) };
          },
        );
        const { moduleRef, userModel, service } = await resolve(users);
        try {
          await expect(
            service.sameMemberAfterMerges(claimed, stored),
          ).resolves.toBe(same);
          expect(users.findMergeLinkById).toHaveBeenCalled();
          expectOnly(
            users,
            userModel,
            'findMergeLinkById',
            users.findMergeLinkById.mock.calls.length,
          );
        } finally {
          await moduleRef.close();
        }
      },
    );

    it('sameMemberAfterMerges answers a merge pointer the port answers raw as no match', async () => {
      const users = usersStub();
      users.findMergeLinkById.mockImplementation(async (...args: unknown[]) => {
        const id = asHex(args[0]);
        return id === MEMBER
          ? { _id: new Types.ObjectId(MEMBER), merged_into_user_id: 'closed' }
          : { _id: new Types.ObjectId(id) };
      });
      const { moduleRef, service } = await resolve(users);
      try {
        await expect(service.sameMemberAfterMerges(MEMBER, KEPT)).resolves.toBe(
          false,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('stampRowMarket asks the port for the market of the owner, by the id the row holds, and stamps it', async () => {
      const users = usersStub();
      users.findConversionOwnerMarketById.mockResolvedValue({
        _id: new Types.ObjectId(MEMBER),
        market: 'VN',
      });
      const { moduleRef, userModel, service } = await resolve(users);
      try {
        const owner = new Types.ObjectId(MEMBER);
        const stamped = (await service.stampRowMarket({
          conversion_id: 'order-1',
          user_id: owner,
        })) as { market?: unknown };

        expect(stamped.market).toBe('VN');
        expectOnly(users, userModel, 'findConversionOwnerMarketById', 1);
        expect(users.findConversionOwnerMarketById.mock.calls[0]).toEqual([
          owner,
        ]);
        expect(users.findConversionOwnerMarketById.mock.calls[0][0]).toBe(
          owner,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('stampRowMarket leaves the row unstamped when the owner has no market', async () => {
      const users = usersStub();
      users.findConversionOwnerMarketById.mockResolvedValue({
        _id: new Types.ObjectId(MEMBER),
      });
      const { moduleRef, service } = await resolve(users);
      try {
        const row = {
          conversion_id: 'order-1',
          user_id: new Types.ObjectId(MEMBER),
        };
        await expect(service.stampRowMarket(row)).resolves.toBe(row);
      } finally {
        await moduleRef.close();
      }
    });

    it('loadClaimAttachMember asks the port for the member by the id text it was given, and answers the row as it came', async () => {
      const users = usersStub();
      const row = {
        _id: new Types.ObjectId(MEMBER),
        market: 'TH',
        disabled: false,
        deletion_requested_at: null,
      };
      users.findClaimAttachMemberById.mockResolvedValue(row);
      const { moduleRef, userModel, service } = await resolve(users);
      try {
        await expect(service.loadClaimAttachMember(MEMBER)).resolves.toBe(row);
        expectOnly(users, userModel, 'findClaimAttachMemberById', 1);
        expect(users.findClaimAttachMemberById.mock.calls[0]).toEqual([MEMBER]);
      } finally {
        await moduleRef.close();
      }
    });

    it.each<[string, keyof UsersStub, (service: Methods) => Promise<unknown>]>([
      [
        'acceptsNoClickOrder',
        'findLivenessById',
        (service) => service.acceptsNoClickOrder(noClickInput()),
      ],
      [
        'forwardMergedOwner',
        'findMergeLinkById',
        (service) =>
          service.forwardMergedOwner({
            conversion_id: 'order-1',
            user_id: new Types.ObjectId(MEMBER),
          }),
      ],
      [
        'sameMemberAfterMerges',
        'findMergeLinkById',
        (service) => service.sameMemberAfterMerges(MEMBER, KEPT),
      ],
      [
        'stampRowMarket',
        'findConversionOwnerMarketById',
        (service) =>
          service.stampRowMarket({
            conversion_id: 'order-1',
            user_id: new Types.ObjectId(MEMBER),
          }),
      ],
      [
        'loadClaimAttachMember',
        'findClaimAttachMemberById',
        (service) => service.loadClaimAttachMember(MEMBER),
      ],
    ])(
      'a store failure of the port reaches the caller of %s as it came',
      async (_name, method, run) => {
        const users = usersStub();
        const storeDown = new Error('users store down (injected)');
        users[method].mockRejectedValue(storeDown);
        const { moduleRef, userModel, service } = await resolve(users);
        try {
          await expect(run(service)).rejects.toBe(storeDown);
          expect(userModel.findById).not.toHaveBeenCalled();
        } finally {
          await moduleRef.close();
        }
      },
    );
  });

  describe('built by position with no port: the reads go to the User model it was given, as on main', () => {
    type Sent = {
      id: unknown;
      projection: unknown;
      lean: boolean;
      exec: boolean;
    };

    /** A User model that records each findById and answers `answer(id)`. */
    function recordingUserModel(answer: (id: unknown) => unknown) {
      const sent: Sent[] = [];
      const model = {
        findById: jest.fn((id: unknown, projection: unknown) => {
          const call: Sent = { id, projection, lean: false, exec: false };
          sent.push(call);
          const query = {
            lean: () => {
              call.lean = true;
              return query;
            },
            exec: async () => {
              call.exec = true;
              return answer(id);
            },
          };
          return query;
        }),
      };
      return { model, sent };
    }

    function byPosition(userModel: unknown): Methods {
      return new ConversionIngestService(
        { who: 'conversion' } as never,
        { who: 'offer' } as never,
        {} as never,
        userModel as never,
      ) as unknown as Methods;
    }

    it('acceptsNoClickOrder sends findById(<ObjectId>, the no-click projection).lean().exec()', async () => {
      const { model, sent } = recordingUserModel((id) => ({ _id: id }));
      await expect(
        byPosition(model).acceptsNoClickOrder(noClickInput()),
      ).resolves.toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0].id).toBeInstanceOf(Types.ObjectId);
      expect(String(sent[0].id)).toBe(MEMBER);
      expect(sent[0].projection).toEqual(NO_CLICK_MEMBER_PROJECTION);
      expect(Object.keys(sent[0].projection as object)).toEqual(
        Object.keys(NO_CLICK_MEMBER_PROJECTION),
      );
      expect(sent[0]).toMatchObject({ lean: true, exec: true });
    });

    it('forwardMergedOwner sends findById(<ObjectId>, { _id: 1, merged_into_user_id: 1 }).lean().exec() per step', async () => {
      const { model, sent } = recordingUserModel((id) =>
        String(id) === MEMBER
          ? { _id: id, merged_into_user_id: new Types.ObjectId(KEPT) }
          : { _id: id },
      );
      const owner = new Types.ObjectId(MEMBER);
      await byPosition(model).forwardMergedOwner({
        conversion_id: 'order-1',
        user_id: owner,
      });
      expect(sent.map((call) => String(call.id))).toEqual([MEMBER, KEPT]);
      for (const call of sent) {
        expect(call.id).toBeInstanceOf(Types.ObjectId);
        expect(call.projection).toEqual({ _id: 1, merged_into_user_id: 1 });
        expect(Object.keys(call.projection as object)).toEqual([
          '_id',
          'merged_into_user_id',
        ]);
        expect(call).toMatchObject({ lean: true, exec: true });
      }
    });

    it('sameMemberAfterMerges sends the same merge-link read for each side', async () => {
      const { model, sent } = recordingUserModel((id) => ({ _id: id }));
      await expect(
        byPosition(model).sameMemberAfterMerges(MEMBER, KEPT),
      ).resolves.toBe(false);
      expect(sent.map((call) => String(call.id)).sort()).toEqual(
        [MEMBER, KEPT].sort(),
      );
      for (const call of sent) {
        expect(call.id).toBeInstanceOf(Types.ObjectId);
        expect(call.projection).toEqual({ _id: 1, merged_into_user_id: 1 });
        expect(call).toMatchObject({ lean: true, exec: true });
      }
    });

    it('stampRowMarket sends findById(<the row id>, { market: 1 }).lean().exec()', async () => {
      const { model, sent } = recordingUserModel((id) => ({
        _id: id,
        market: 'VN',
      }));
      const owner = new Types.ObjectId(MEMBER);
      const stamped = (await byPosition(model).stampRowMarket({
        conversion_id: 'order-1',
        user_id: owner,
      })) as { market?: unknown };
      expect(stamped.market).toBe('VN');
      expect(sent).toHaveLength(1);
      expect(sent[0].id).toBe(owner);
      expect(sent[0].projection).toEqual({ market: 1 });
      expect(sent[0]).toMatchObject({ lean: true, exec: true });
    });

    it('loadClaimAttachMember sends findById(<the id text>, { market, disabled, deletion_requested_at }).lean().exec()', async () => {
      const row = { _id: new Types.ObjectId(MEMBER), market: 'TH' };
      const { model, sent } = recordingUserModel(() => row);
      await expect(
        byPosition(model).loadClaimAttachMember(MEMBER),
      ).resolves.toBe(row);
      expect(sent).toHaveLength(1);
      expect(sent[0].id).toBe(MEMBER);
      expect(sent[0].projection).toEqual({
        market: 1,
        disabled: 1,
        deletion_requested_at: 1,
      });
      expect(Object.keys(sent[0].projection as object)).toEqual([
        'market',
        'disabled',
        'deletion_requested_at',
      ]);
      expect(sent[0]).toMatchObject({ lean: true, exec: true });
    });
  });

  it('the liveness read of the Mongo adapter projects exactly NO_CLICK_MEMBER_PROJECTION, in its key order', async () => {
    const seen: unknown[] = [];
    const adapter = new MongoUserReadAdapter({
      findById: (_id: unknown, projection: unknown) => {
        seen.push(projection);
        return { lean: () => ({ exec: async () => null }) };
      },
    } as never);
    await adapter.findLivenessById(new Types.ObjectId(MEMBER));
    expect(seen).toEqual([NO_CLICK_MEMBER_PROJECTION]);
    expect(Object.keys(seen[0] as object)).toEqual(
      Object.keys(NO_CLICK_MEMBER_PROJECTION),
    );
  });
});
