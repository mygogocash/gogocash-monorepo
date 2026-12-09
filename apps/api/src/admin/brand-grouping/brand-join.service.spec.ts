import {
  BadRequestException,
  Logger,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import {
  ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BRAND_DELETED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  ADMIN_V2_BRAND_JOIN_ERROR_CODES,
  ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM_MESSAGE,
  ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
  adminV2BrandJoinBrandChangedMessage,
  adminV2BrandJoinBrandSwitchedOffMessage,
  adminV2BrandJoinCountryLeftOutMessage,
  adminV2BrandJoinCountryNotInCampaignMessage,
  adminV2BrandJoinUndoRoutedMessage,
} from '@gogocash/contracts';

import { FEATURE_ERROR_CODES } from 'src/common/feature-error-codes';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { BRAND_JOIN_CODES } from './brand-join.codes';
import { MongoBrandJoinAdapter } from './brand-join.mongo.adapter';
import { BrandJoinService } from './brand-join.service';

/** The session of the unit's transaction: a stand-in the transaction bridge accepts. */
const SESSION = { transaction: { isActive: true } } as unknown as ClientSession;
/**
 * A fresh token of that transaction for each run: a duplicate key poisons the
 * token it ends, as a run's token, so one test's duplicate must not reach the
 * next. The adapter (#6402 Part 38) reads `SESSION` from it.
 */
const freshToken = () => mongoTokenFor(SESSION);

const PROGRAM = new Types.ObjectId();
const SIBLING = new Types.ObjectId();
const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();
const OTHER = new Types.ObjectId();
const JOIN = new Types.ObjectId();
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionSlugs: ['sea'] },
  countrySet: ['TH', 'SG', 'MY', 'ID', 'PH', 'VN'],
} as AdminGeoAccess;

/** A Mongoose query stand-in: chainable, resolving to `value`. */
function q<T>(value: T) {
  const query = {
    lean: jest.fn(() => query),
    exec: jest.fn().mockResolvedValue(value),
    session: jest.fn(() => query),
    sort: jest.fn(() => query),
    limit: jest.fn(() => query),
    select: jest.fn(() => query),
    then: (
      resolve: (v: T) => unknown,
      reject?: (e: unknown) => unknown,
    ): Promise<unknown> => Promise.resolve(value).then(resolve, reject),
  };
  return query;
}

/** The status and code of a refusal, so each test pins both. */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    const body = http.getResponse() as string | Record<string, unknown>;
    return {
      error: http,
      status: http.getStatus(),
      code: typeof body === 'object' ? body.code : undefined,
      message: typeof body === 'object' ? body.message : body,
    };
  }
  throw new Error('expected a refusal');
}

/** Board 4B's sample: one Shopee link on Involve Asia for three countries. */
function campaignRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: PROGRAM,
    source: 'involve',
    offer_id: 7208,
    offer_name: 'Shopee - CPS',
    countries_iso: ['TH', 'SG', 'MY'],
    status: 'pending_review',
    disabled: true,
    ...overrides,
  };
}

function shopee(overrides: Record<string, unknown> = {}) {
  return {
    _id: SHOPEE,
    brand_name: 'Shopee',
    is_global: false,
    default_country: 'TH',
    disabled: false,
    ...overrides,
  };
}

const picksFor = (brand: Types.ObjectId, ...countries: string[]) =>
  countries.map((country) => ({ country, brand_id: String(brand) }));

const DTO = {
  partner: 'involve' as const,
  campaign_id: '7208',
  picks: picksFor(SHOPEE, 'TH', 'SG', 'MY'),
  request_id: 'join-12345678',
};

describe('BrandJoinService (#5486 slice C)', () => {
  let offerModel: {
    find: jest.Mock;
    findById: jest.Mock;
    updateOne: jest.Mock;
  };
  let brandModel: { findById: jest.Mock; updateOne: jest.Mock };
  let joinModel: {
    findOne: jest.Mock;
    findById: jest.Mock;
    create: jest.Mock;
    findOneAndUpdate: jest.Mock;
    deleteOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let routeModel: { countDocuments: jest.Mock };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };
  let activity: { appendRequiredInTx: jest.Mock };
  let campaignRows: Array<Record<string, unknown>>;
  let members: Array<Record<string, unknown>>;
  let service: BrandJoinService;

  const useLegacyWrites = () =>
    categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );
  const nothingWritten = () => {
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(brandModel.updateOne).not.toHaveBeenCalled();
    expect(joinModel.create).not.toHaveBeenCalled();
    expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    campaignRows = [campaignRow()];
    members = [];
    offerModel = {
      find: jest.fn((filter: Record<string, unknown>) =>
        q('offer_id' in filter ? campaignRows : members),
      ),
      findById: jest.fn(() => q(null)),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    brandModel = {
      findById: jest.fn(() => q(shopee())),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    joinModel = {
      findOne: jest.fn(() => q(null)),
      findById: jest.fn(() => q(null)),
      create: jest.fn(async (docs: Array<Record<string, unknown>>) =>
        docs.map((d) => ({ ...d, _id: JOIN })),
      ),
      findOneAndUpdate: jest.fn(() => q(null)),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    routeModel = { countDocuments: jest.fn(() => q(0)) };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ enforced }) => enforced()),
      withIntegrityMutationWithTx: jest.fn((work) => work(freshToken())),
    };
    activity = { appendRequiredInTx: jest.fn().mockResolvedValue(undefined) };
    service = new BrandJoinService(
      new MongoBrandJoinAdapter(
        offerModel as never,
        brandModel as never,
        joinModel as never,
        routeModel as never,
      ),
      categoryIntegrity as never,
      activity as never,
    );
  });

  it('sends exactly the contract codes, each allowlisted for the admin', () => {
    expect([...BRAND_JOIN_CODES]).toEqual([...ADMIN_V2_BRAND_JOIN_ERROR_CODES]);
    for (const code of BRAND_JOIN_CODES) {
      expect(FEATURE_ERROR_CODES as readonly string[]).toContain(code);
    }
  });

  describe('join', () => {
    it('given the same brand in every country of the link > then only brand_id is written, in one transaction, with its record and activity entry', async () => {
      const result = await service.join(DTO, HQ_ACCESS, ACTOR);

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
      // The campaign is read as the brand match reads it (Involve's legacy
      // null source included), at most two rows.
      expect(offerModel.find).toHaveBeenCalledWith({
        source: { $in: ['involve', null] },
        offer_id: 7208,
      });
      // The program write: only brand_id, and only while the program is
      // still in no brand and as it was read.
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, options] = offerModel.updateOne.mock.calls[0];
      expect(filter).toEqual({
        _id: PROGRAM,
        brand_id: null,
        status: 'pending_review',
        disabled: true,
        countries_iso: ['TH', 'SG', 'MY'],
        countries: null,
        is_global: null,
      });
      expect(update).toEqual({ $set: { brand_id: SHOPEE } });
      expect(options).toEqual({ session: SESSION });
      // The brand must still be there and on: writing it makes a racing
      // delete or switch-off conflict with this transaction.
      expect(brandModel.updateOne).toHaveBeenCalledWith(
        { _id: SHOPEE, disabled: { $ne: true } },
        { $set: { updatedAt: expect.any(Date) } },
        { session: SESSION },
      );
      const [[docs, createOptions]] = joinModel.create.mock.calls;
      expect(createOptions).toEqual({ session: SESSION });
      expect(docs[0]).toMatchObject({
        request_id: 'join-12345678',
        payload_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        partner: 'involve',
        campaign_id: '7208',
        program_id: PROGRAM,
        brand_id: SHOPEE,
        brand_name: 'Shopee',
        countries: ['TH', 'SG', 'MY'],
        program_before: {
          brand_id: null,
          status: 'pending_review',
          disabled: true,
        },
        status: 'joined',
        joined_by: ACTOR,
      });
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          action: 'brand.join.applied',
          entity_type: 'brand',
          entity_id: String(SHOPEE),
          summary:
            'Joined Shopee - CPS (Involve Asia 7208) to Shopee in TH, SG, MY',
          metadata: expect.objectContaining({
            market: ['TH', 'SG', 'MY'],
            scope_kind: 'hq',
            join_id: String(JOIN),
            partner: 'involve',
            campaign_id: '7208',
            program_id: String(PROGRAM),
            brand_id: String(SHOPEE),
            countries: ['TH', 'SG', 'MY'],
            program_before: { brand_id: null },
            program_after: { brand_id: String(SHOPEE) },
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(mongoSessionOf(activity.appendRequiredInTx.mock.calls[0][1])).toBe(
        SESSION,
      );
      expect(result).toEqual({
        join: {
          undo_id: String(JOIN),
          request_id: 'join-12345678',
          partner: 'involve',
          campaign_id: '7208',
          program_id: String(PROGRAM),
          brand_id: String(SHOPEE),
          brand_name: 'Shopee',
          countries: ['TH', 'SG', 'MY'],
          status: 'joined',
          joined_at: expect.any(String),
          undone_at: null,
        },
        replayed: false,
      });
    });

    it('given picks sent in another order > then the countries are kept in tab order', async () => {
      const result = await service.join(
        { ...DTO, picks: picksFor(SHOPEE, 'MY', 'TH', 'SG') },
        HQ_ACCESS,
        ACTOR,
      );
      expect(result.join.countries).toEqual(['TH', 'SG', 'MY']);
    });

    it('given picks that name different brands in different countries > then it is refused in its own words before anything is read', async () => {
      const r = await refusal(
        service.join(
          {
            ...DTO,
            picks: [...picksFor(SHOPEE, 'TH', 'SG'), ...picksFor(LAZADA, 'MY')],
          },
          HQ_ACCESS,
          ACTOR,
        ),
      );
      expect(r.error).toBeInstanceOf(BadRequestException);
      expect(r.code).toBe('BRAND_JOIN_DIFFERENT_BRANDS');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE);
      expect(offerModel.find).not.toHaveBeenCalled();
      expect(joinModel.findOne).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('given a retry with the same request id and body > then the first join answers again and nothing is joined twice', async () => {
      await service.join(DTO, HQ_ACCESS, ACTOR);
      const [[docs]] = joinModel.create.mock.calls;
      joinModel.findOne.mockReturnValue(q({ ...docs[0], _id: JOIN }));
      offerModel.updateOne.mockClear();
      joinModel.create.mockClear();
      activity.appendRequiredInTx.mockClear();

      // The same picks in another order are the same body.
      const again = await service.join(
        { ...DTO, picks: picksFor(SHOPEE, 'MY', 'SG', 'TH') },
        HQ_ACCESS,
        ACTOR,
      );

      expect(joinModel.findOne).toHaveBeenCalledWith({
        request_id: 'join-12345678',
      });
      expect(again.replayed).toBe(true);
      expect(again.join.undo_id).toBe(String(JOIN));
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(joinModel.create).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given a retry after Undo > then it answers the join as it is now (undone) and joins nothing', async () => {
      await service.join(DTO, HQ_ACCESS, ACTOR);
      const [[docs]] = joinModel.create.mock.calls;
      joinModel.findOne.mockReturnValue(
        q({
          ...docs[0],
          _id: JOIN,
          status: 'undone',
          undone_at: new Date('2026-11-04T10:00:00Z'),
        }),
      );
      offerModel.updateOne.mockClear();

      const again = await service.join(DTO, HQ_ACCESS, ACTOR);

      expect(again).toMatchObject({
        replayed: true,
        join: { status: 'undone', undone_at: '2026-11-04T10:00:00.000Z' },
      });
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the same request id with other picks > then it is refused and nothing is joined', async () => {
      joinModel.findOne.mockReturnValue(
        q({
          _id: JOIN,
          request_id: 'join-12345678',
          payload_hash: 'f'.repeat(64),
          countries: ['TH'],
        }),
      );
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(ConflictException);
      expect(r.code).toBe('BRAND_JOIN_REQUEST_REUSED');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE);
      nothingWritten();
    });

    // #4336 (sibling of review L1 on #5671, from the #5694 review): the join
    // under this request id went through, so the 403 that withholds its
    // result carries a code. Create brand then says the join ran earlier
    // instead of "Adding the link did not finish".
    it('given a retry of a finished join with the same body, now outside the admin markets > then the coded 403 says it went through, answers nothing of it and joins nothing', async () => {
      await service.join(DTO, HQ_ACCESS, ACTOR);
      const [[docs]] = joinModel.create.mock.calls;
      joinModel.findOne.mockReturnValue(q({ ...docs[0], _id: JOIN }));
      offerModel.find.mockClear();
      offerModel.updateOne.mockClear();
      brandModel.findById.mockClear();
      brandModel.updateOne.mockClear();
      joinModel.create.mockClear();
      activity.appendRequiredInTx.mockClear();

      const r = await refusal(service.join(DTO, TH_ONLY, ACTOR));

      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect(r.error.getResponse()).toEqual({
        code: 'BRAND_JOIN_REPLAY_OUT_OF_SCOPE',
        message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
      });
      // No program, brand, country or undo id of the join leaks.
      expect(JSON.stringify(r.error.getResponse())).not.toMatch(
        /Shopee|7208|SG|MY/,
      );
      nothingWritten();
      // Answered from the record alone: no campaign or brand is read.
      expect(offerModel.find).not.toHaveBeenCalled();
      expect(brandModel.findById).not.toHaveBeenCalled();
    });

    // Review round 1 L4 on #5717: the join may have been undone since. The
    // coded 403 answers the same for a join that stands and one undone, so
    // it tells an admin outside the markets nothing of the record's status,
    // and its words hold for both: they never say the link is in the brand.
    it.each(['joined', 'undone'] as const)(
      'given a retry of a finished join (now %s) with the same body, outside the admin markets > then the same coded 403, whose words hold whether or not the join was undone',
      async (status) => {
        await service.join(DTO, HQ_ACCESS, ACTOR);
        const [[docs]] = joinModel.create.mock.calls;
        joinModel.findOne.mockReturnValue(q({ ...docs[0], _id: JOIN, status }));
        const r = await refusal(service.join(DTO, TH_ONLY, ACTOR));
        expect(r.error.getResponse()).toEqual({
          code: 'BRAND_JOIN_REPLAY_OUT_OF_SCOPE',
          message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
        });
        expect(ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE).not.toMatch(
          /\badded\b/,
        );
        expect(ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE).toMatch(
          /undone/,
        );
      },
    );

    it('given a region lead whose markets leave out a country of the finished join > then the coded 403 too', async () => {
      await service.join(DTO, HQ_ACCESS, ACTOR);
      const [[docs]] = joinModel.create.mock.calls;
      joinModel.findOne.mockReturnValue(
        q({ ...docs[0], _id: JOIN, countries: ['TH', 'SG', 'JP'] }),
      );
      const r = await refusal(service.join(DTO, SEA_REGION, ACTOR));
      expect(r.status).toBe(403);
      expect(r.code).toBe('BRAND_JOIN_REPLAY_OUT_OF_SCOPE');
    });

    it('given a retry of a finished join inside the admin markets > then it replays, uncoded and unrefused', async () => {
      await service.join(DTO, HQ_ACCESS, ACTOR);
      const [[docs]] = joinModel.create.mock.calls;
      joinModel.findOne.mockReturnValue(
        q({ ...docs[0], _id: JOIN, countries: ['TH'] }),
      );
      const again = await service.join(DTO, TH_ONLY, ACTOR);
      expect(again.replayed).toBe(true);
      expect(again.join.undo_id).toBe(String(JOIN));
    });

    it('given the same request id with another body, outside the admin markets > then the plain out-of-scope 403 with no code: it is not this join', async () => {
      joinModel.findOne.mockReturnValue(
        q({
          _id: JOIN,
          request_id: 'join-12345678',
          payload_hash: 'f'.repeat(64),
          countries: ['TH', 'SG'],
        }),
      );
      const r = await refusal(service.join(DTO, TH_ONLY, ACTOR));
      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect(r.error.getResponse()).toEqual(
        new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE).getResponse(),
      );
      nothingWritten();
    });

    it('given no synced campaign with that id > then it is 404 in its own words', async () => {
      campaignRows = [];
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(NotFoundException);
      expect(r.code).toBe('BRAND_JOIN_CAMPAIGN_NOT_FOUND');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE);
      nothingWritten();
    });

    it('given AccessTrade > then only that partner is read (no legacy null source)', async () => {
      campaignRows = [];
      await refusal(
        service.join(
          { ...DTO, partner: 'accesstrade', campaign_id: '9001' },
          HQ_ACCESS,
          ACTOR,
        ),
      );
      expect(offerModel.find).toHaveBeenCalledWith({
        source: 'accesstrade',
        offer_id: 9001,
      });
    });

    it('given a link that works outside the admin markets > then it is refused without naming them, and the brand is never read', async () => {
      const r = await refusal(
        service.join({ ...DTO, picks: picksFor(SHOPEE, 'TH') }, TH_ONLY, ACTOR),
      );
      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect(r.code).toBeUndefined();
      expect(r.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(brandModel.findById).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('given a worldwide link and a country team > then it is refused', async () => {
      campaignRows = [campaignRow({ countries_iso: ['INTERNATIONAL'] })];
      const r = await refusal(
        service.join({ ...DTO, picks: picksFor(SHOPEE, 'TH') }, TH_ONLY, ACTOR),
      );
      expect(r.status).toBe(403);
      expect(r.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      nothingWritten();
    });

    it('given a worldwide link and a region lead > then every market tab is needed, so one outside the region is refused', async () => {
      campaignRows = [campaignRow({ is_global: true, countries_iso: [] })];
      const r = await refusal(
        service.join(
          {
            ...DTO,
            picks: picksFor(SHOPEE, 'TH', 'SG', 'MY', 'ID', 'PH', 'VN'),
          },
          { ...SEA_REGION, countrySet: ['TH', 'SG', 'MY'] },
          ACTOR,
        ),
      );
      expect(r.status).toBe(403);
      nothingWritten();
    });

    it('given a worldwide link and head office > then the picks must name every market tab', async () => {
      campaignRows = [campaignRow({ is_global: true, countries_iso: [] })];
      const r = await refusal(
        service.join(
          { ...DTO, picks: picksFor(SHOPEE, 'TH', 'SG', 'MY') },
          HQ_ACCESS,
          ACTOR,
        ),
      );
      expect(r.code).toBe('BRAND_JOIN_COUNTRY_LEFT_OUT');
      expect(r.message).toBe(
        adminV2BrandJoinCountryLeftOutMessage(['ID', 'PH', 'VN']),
      );

      const joined = await service.join(
        {
          ...DTO,
          picks: picksFor(SHOPEE, 'VN', 'TH', 'SG', 'MY', 'ID', 'PH'),
        },
        HQ_ACCESS,
        ACTOR,
      );
      expect(joined.join.countries).toEqual([
        'TH',
        'SG',
        'MY',
        'ID',
        'PH',
        'VN',
      ]);
    });

    it('given a Thailand team, a Thailand link and a Thailand brand > then it joins', async () => {
      campaignRows = [campaignRow({ countries_iso: ['TH'] })];
      members = [{ countries_iso: ['TH'] }];
      const result = await service.join(
        { ...DTO, picks: picksFor(SHOPEE, 'TH') },
        TH_ONLY,
        ACTOR,
      );
      expect(result.join.countries).toEqual(['TH']);
      expect(offerModel.find).toHaveBeenCalledWith({ brand_id: SHOPEE });
      expect(
        activity.appendRequiredInTx.mock.calls[0][0].metadata,
      ).toMatchObject({
        market: 'TH',
        scope_kind: 'country',
      });
    });

    it('given a brand the admin may not change (not worldwide) > then it is refused without naming it, with no code', async () => {
      campaignRows = [campaignRow({ countries_iso: ['TH'] })];
      brandModel.findById.mockReturnValue(q(shopee({ default_country: 'SG' })));
      members = [{ countries_iso: ['SG'] }];
      const r = await refusal(
        service.join({ ...DTO, picks: picksFor(SHOPEE, 'TH') }, TH_ONLY, ACTOR),
      );
      expect(r.status).toBe(403);
      expect(r.code).toBeUndefined();
      expect(r.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      nothingWritten();
    });

    it('given a worldwide brand and a country team > then it is refused with its own code and words, as brand grouping refuses it', async () => {
      campaignRows = [campaignRow({ countries_iso: ['TH'] })];
      brandModel.findById.mockReturnValue(q(shopee({ is_global: true })));
      const r = await refusal(
        service.join({ ...DTO, picks: picksFor(SHOPEE, 'TH') }, TH_ONLY, ACTOR),
      );
      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect(r.code).toBe('BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM');
      expect(r.message).toBe(
        ADMIN_V2_BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM_MESSAGE,
      );
      nothingWritten();
    });

    it('given a worldwide brand and a region lead > then it joins (only country teams are refused)', async () => {
      campaignRows = [campaignRow({ countries_iso: ['TH'] })];
      brandModel.findById.mockReturnValue(q(shopee({ is_global: true })));
      const result = await service.join(
        { ...DTO, picks: picksFor(SHOPEE, 'TH') },
        SEA_REGION,
        ACTOR,
      );
      expect(result.join.countries).toEqual(['TH']);
    });

    it('given the link as read > then the write also compares its countries and worldwide flag, so a country added meanwhile refuses the join', async () => {
      campaignRows = [
        campaignRow({
          countries: 'Thailand, Singapore, Malaysia',
          countries_iso: ['TH', 'SG', 'MY'],
          is_global: false,
        }),
      ];
      await service.join(DTO, HQ_ACCESS, ACTOR);
      expect(offerModel.updateOne.mock.calls[0][0]).toEqual({
        _id: PROGRAM,
        brand_id: null,
        status: 'pending_review',
        disabled: true,
        countries_iso: ['TH', 'SG', 'MY'],
        countries: 'Thailand, Singapore, Malaysia',
        is_global: false,
      });

      // A writer added VN between the read and the write: the filter no
      // longer matches, and the join says the link changed.
      offerModel.updateOne.mockClear();
      offerModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      joinModel.create.mockClear();
      const r = await refusal(
        service.join({ ...DTO, request_id: 'join-87654321' }, HQ_ACCESS, ACTOR),
      );
      expect(r.code).toBe('BRAND_JOIN_CHANGED');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE);
      expect(joinModel.create).not.toHaveBeenCalled();
    });

    it('given a link one of our brands already holds > then it is refused in the brand match words and no brand is read', async () => {
      campaignRows = [campaignRow({ brand_id: OTHER })];
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(ConflictException);
      expect(r.code).toBe('BRAND_JOIN_LINK_HELD');
      expect(r.message).toBe(ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE);
      expect(brandModel.findById).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('given a link already in the picked brand > then it is refused too (a join never runs twice)', async () => {
      campaignRows = [campaignRow({ brand_id: SHOPEE })];
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_LINK_HELD');
      nothingWritten();
    });

    it('given a legacy Involve row of the same campaign in a brand > then the link counts as held', async () => {
      campaignRows = [
        campaignRow(),
        campaignRow({ _id: SIBLING, source: null, brand_id: OTHER }),
      ];
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_LINK_HELD');
      nothingWritten();
    });

    it('given two free rows of one campaign > then the oldest joins and the other is held still by a guarded write', async () => {
      const older = new Types.ObjectId('000000000000000000000001');
      campaignRows = [
        campaignRow({ _id: SIBLING, source: null }),
        campaignRow({ _id: older }),
      ];
      await service.join(DTO, HQ_ACCESS, ACTOR);
      expect(offerModel.updateOne.mock.calls[0][0]).toMatchObject({
        _id: older,
        brand_id: null,
      });
      // The other row: no field of ours changes, but a write that matches
      // only while it is in no brand makes a racing grouping of it
      // conflict, so the campaign never lands in two brands.
      expect(offerModel.updateOne.mock.calls[1]).toEqual([
        { _id: SIBLING, brand_id: null },
        { $set: { updatedAt: expect.any(Date) } },
        { session: SESSION },
      ]);
    });

    it('given a pick in a country the link does not work in > then it is refused naming that country', async () => {
      const r = await refusal(
        service.join(
          { ...DTO, picks: picksFor(SHOPEE, 'TH', 'SG', 'MY', 'VN') },
          HQ_ACCESS,
          ACTOR,
        ),
      );
      expect(r.error).toBeInstanceOf(BadRequestException);
      expect(r.code).toBe('BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN');
      expect(r.message).toBe(adminV2BrandJoinCountryNotInCampaignMessage('VN'));
      nothingWritten();
    });

    it('given a link with no country stored > then every pick is a country it does not work in', async () => {
      campaignRows = [campaignRow({ countries_iso: [], countries: '' })];
      const r = await refusal(
        service.join(
          { ...DTO, picks: picksFor(SHOPEE, 'TH') },
          HQ_ACCESS,
          ACTOR,
        ),
      );
      expect(r.code).toBe('BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN');
      nothingWritten();
    });

    it('given a country of the link with no pick > then it is refused naming the countries left out, in tab order', async () => {
      const r = await refusal(
        service.join(
          { ...DTO, picks: picksFor(SHOPEE, 'SG') },
          HQ_ACCESS,
          ACTOR,
        ),
      );
      expect(r.error).toBeInstanceOf(BadRequestException);
      expect(r.code).toBe('BRAND_JOIN_COUNTRY_LEFT_OUT');
      expect(r.message).toBe(
        adminV2BrandJoinCountryLeftOutMessage(['TH', 'MY']),
      );
      nothingWritten();
    });

    it('given a brand that does not exist > then it is 404', async () => {
      brandModel.findById.mockReturnValue(q(null));
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(NotFoundException);
      expect(r.code).toBe('BRAND_JOIN_BRAND_NOT_FOUND');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE);
      nothingWritten();
    });

    it('given a deleted brand (off with no switch-off record) > then it is 404 in its own words', async () => {
      brandModel.findById.mockReturnValue(q(shopee({ disabled: true })));
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(NotFoundException);
      expect(r.code).toBe('BRAND_JOIN_BRAND_NOT_FOUND');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_BRAND_DELETED_MESSAGE);
      nothingWritten();
    });

    it('given a switched-off brand > then it is refused naming it, as brand grouping and Attach refuse it', async () => {
      brandModel.findById.mockReturnValue(
        q(
          shopee({
            disabled: true,
            switched_off: { at: new Date(), reason: 'Paused' },
          }),
        ),
      );
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(ConflictException);
      expect(r.code).toBe('BRAND_JOIN_BRAND_SWITCHED_OFF');
      expect(r.message).toBe(adminV2BrandJoinBrandSwitchedOffMessage('Shopee'));
      nothingWritten();
    });

    it('given the program changed between the checks and the write > then nothing is joined and it says so', async () => {
      offerModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(ConflictException);
      expect(r.code).toBe('BRAND_JOIN_CHANGED');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE);
      expect(joinModel.create).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given the brand was deleted or switched off during the join > then nothing is joined', async () => {
      brandModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_CHANGED');
      expect(r.message).toBe(adminV2BrandJoinBrandChangedMessage('Shopee'));
      expect(joinModel.create).not.toHaveBeenCalled();
    });

    it('given the other row of the campaign was grouped during the join > then nothing is joined', async () => {
      campaignRows = [
        campaignRow(),
        campaignRow({ _id: SIBLING, source: null }),
      ];
      offerModel.updateOne
        .mockResolvedValueOnce({ matchedCount: 1 })
        .mockResolvedValueOnce({ matchedCount: 0 });
      const r = await refusal(service.join(DTO, HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_CHANGED');
      expect(joinModel.create).not.toHaveBeenCalled();
    });

    it('given two joins with one request id at once > then the loser answers the winner', async () => {
      const winner = {
        _id: JOIN,
        request_id: 'join-12345678',
        partner: 'involve',
        campaign_id: '7208',
        program_id: PROGRAM,
        brand_id: SHOPEE,
        brand_name: 'Shopee',
        countries: ['TH', 'SG', 'MY'],
        status: 'joined',
        joined_at: new Date(),
      };
      let first = true;
      joinModel.findOne.mockImplementation(() => {
        if (first) {
          first = false;
          return q(null);
        }
        return q({ ...winner, payload_hash: hashOfLastCreate() });
      });
      joinModel.create.mockImplementationOnce(async (docs) => {
        lastHash = docs[0].payload_hash;
        throw Object.assign(new Error('E11000 duplicate key'), {
          code: 11000,
        });
      });

      const result = await service.join(DTO, HQ_ACCESS, ACTOR);

      expect(result.replayed).toBe(true);
      expect(result.join.undo_id).toBe(String(JOIN));
    });

    it('given the activity entry cannot be written > then the join fails with it', async () => {
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );
      await expect(service.join(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'audit down',
      );
    });

    it('given category integrity is not active > then a later failure puts the program back', async () => {
      useLegacyWrites();
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );

      await expect(service.join(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'audit down',
      );

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).not.toHaveBeenCalled();
      expect(offerModel.updateOne.mock.calls[0][2]).toBeUndefined();
      // The put-back matches only the program as the join left it, so it
      // never takes the brand off a program approved or switched meanwhile.
      expect(offerModel.updateOne).toHaveBeenLastCalledWith(
        {
          _id: PROGRAM,
          brand_id: SHOPEE,
          status: 'pending_review',
          disabled: true,
        },
        { $unset: { brand_id: 1 } },
      );
      expect(joinModel.deleteOne).toHaveBeenCalledWith({ _id: JOIN });
    });

    it('given category integrity is not active and the program changed before the put-back > then the program left in the brand is logged by its id (#5549)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        useLegacyWrites();
        activity.appendRequiredInTx.mockRejectedValueOnce(
          new Error('audit down'),
        );
        // The join's write matches; the guarded put-back then matches
        // nothing, as another writer approved or switched the program.
        offerModel.updateOne
          .mockResolvedValueOnce({ matchedCount: 1 })
          .mockResolvedValueOnce({ matchedCount: 0 });

        await expect(service.join(DTO, HQ_ACCESS, ACTOR)).rejects.toThrow(
          'audit down',
        );

        const messages = warn.mock.calls.map(([message]) => String(message));
        expect(messages).toEqual([
          `A put-back after a failed brand write matched nothing at join ${String(PROGRAM)} into brand ${String(SHOPEE)} (another writer changed it meanwhile); the write it undoes is left in place.`,
        ]);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('undo', () => {
    function joinedRecord(overrides: Record<string, unknown> = {}) {
      return {
        _id: JOIN,
        request_id: 'join-12345678',
        payload_hash: 'a'.repeat(64),
        partner: 'involve',
        campaign_id: '7208',
        program_id: PROGRAM,
        brand_id: SHOPEE,
        brand_name: 'Shopee',
        countries: ['TH', 'SG', 'MY'],
        program_before: {
          brand_id: null,
          status: 'pending_review',
          disabled: true,
        },
        status: 'joined',
        joined_by: ACTOR,
        joined_at: new Date('2026-11-04T09:00:00Z'),
        ...overrides,
      };
    }

    beforeEach(() => {
      joinModel.findById.mockReturnValue(q(joinedRecord()));
      offerModel.findById.mockReturnValue(q(campaignRow({ brand_id: SHOPEE })));
      joinModel.findOneAndUpdate.mockImplementation(
        (_filter: unknown, update: { $set: Record<string, unknown> }) =>
          q(joinedRecord(update.$set)),
      );
    });

    it('given a join nothing has touched since > then the program has no brand again, in one transaction, recorded and audited', async () => {
      const result = await service.undo(String(JOIN), HQ_ACCESS, ACTOR);

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
      expect(routeModel.countDocuments).toHaveBeenCalledWith({
        brand_id: SHOPEE,
        integration_id: PROGRAM,
      });
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      // #5549: the countries and worldwide flag as this Undo read them (the
      // admin's markets were checked on them), so a country added before
      // the write refuses the Undo instead of acting unchecked.
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        {
          _id: PROGRAM,
          brand_id: SHOPEE,
          status: 'pending_review',
          disabled: true,
          countries_iso: ['TH', 'SG', 'MY'],
          countries: null,
          is_global: null,
        },
        { $unset: { brand_id: 1 } },
        { session: SESSION },
      );
      expect(joinModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: JOIN, status: 'joined' },
        {
          $set: {
            status: 'undone',
            undone_by: ACTOR,
            undone_at: expect.any(Date),
          },
        },
        { session: SESSION, returnDocument: 'after' },
      );
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.join.undone',
          entity_type: 'brand',
          entity_id: String(SHOPEE),
          summary:
            'Undid the join of Involve Asia 7208 to Shopee in TH, SG, MY',
          metadata: expect.objectContaining({
            market: ['TH', 'SG', 'MY'],
            join_id: String(JOIN),
            program_id: String(PROGRAM),
            brand_id: String(SHOPEE),
            countries: ['TH', 'SG', 'MY'],
            program_before: { brand_id: String(SHOPEE) },
            program_after: { brand_id: null },
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(mongoSessionOf(activity.appendRequiredInTx.mock.calls[0][1])).toBe(
        SESSION,
      );
      expect(result).toMatchObject({
        replayed: false,
        join: { undo_id: String(JOIN), status: 'undone' },
      });
      expect(result.join.undone_at).toEqual(expect.any(String));
    });

    it('given an id that is not one > then it is 400', async () => {
      const r = await refusal(service.undo('nope', HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(BadRequestException);
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE);
    });

    it('given no such join > then it is 404 in its own words', async () => {
      joinModel.findById.mockReturnValue(q(null));
      const r = await refusal(service.undo(String(JOIN), HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(NotFoundException);
      expect(r.code).toBe('BRAND_JOIN_NOT_FOUND');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE);
    });

    it('given a join outside the admin markets > then it is refused and nothing is undone', async () => {
      const r = await refusal(service.undo(String(JOIN), TH_ONLY, ACTOR));
      expect(r.status).toBe(403);
      expect(r.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a Thailand join and a Thailand team > then it undoes', async () => {
      joinModel.findById.mockReturnValue(
        q(joinedRecord({ countries: ['TH'] })),
      );
      offerModel.findById.mockReturnValue(
        q(campaignRow({ brand_id: SHOPEE, countries_iso: ['TH'] })),
      );
      members = [{ countries_iso: ['TH'] }];
      const result = await service.undo(String(JOIN), TH_ONLY, ACTOR);
      expect(result.join.status).toBe('undone');
    });

    it('given a join already undone > then it answers it again and writes nothing', async () => {
      joinModel.findById.mockReturnValue(
        q(joinedRecord({ status: 'undone', undone_at: new Date() })),
      );
      const result = await service.undo(String(JOIN), HQ_ACCESS, ACTOR);
      expect(result.replayed).toBe(true);
      expect(result.join.status).toBe('undone');
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given the program moved to another brand since > then nothing is undone and it says so', async () => {
      offerModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      offerModel.findById
        .mockReturnValueOnce(q(campaignRow({ brand_id: SHOPEE })))
        .mockReturnValueOnce(q(campaignRow({ brand_id: OTHER })));
      const r = await refusal(service.undo(String(JOIN), HQ_ACCESS, ACTOR));
      expect(r.error).toBeInstanceOf(ConflictException);
      expect(r.code).toBe('BRAND_JOIN_UNDO_CHANGED');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE);
      expect(joinModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given the program went live since > then nothing is undone, so no live program is left with no brand', async () => {
      offerModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      offerModel.findById
        .mockReturnValueOnce(q(campaignRow({ brand_id: SHOPEE })))
        .mockReturnValueOnce(
          q(
            campaignRow({
              brand_id: SHOPEE,
              status: 'approved',
              disabled: false,
            }),
          ),
        );
      const r = await refusal(service.undo(String(JOIN), HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_UNDO_CHANGED');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE);
      expect(joinModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given the program is now a brand route of the brand > then nothing is undone', async () => {
      routeModel.countDocuments.mockReturnValueOnce(q(1));
      const r = await refusal(service.undo(String(JOIN), HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_UNDO_CHANGED');
      expect(r.message).toBe(adminV2BrandJoinUndoRoutedMessage('Shopee'));
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the program is gone > then nothing is undone', async () => {
      offerModel.findById.mockReturnValue(q(null));
      offerModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      const r = await refusal(service.undo(String(JOIN), HQ_ACCESS, ACTOR));
      expect(r.code).toBe('BRAND_JOIN_UNDO_CHANGED');
      expect(r.message).toBe(ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE);
    });

    it('given two Undos at once > then the loser answers the finished join', async () => {
      joinModel.findOneAndUpdate.mockReturnValueOnce(q(null));
      joinModel.findById
        .mockReturnValueOnce(q(joinedRecord()))
        .mockReturnValueOnce(
          q(joinedRecord({ status: 'undone', undone_at: new Date() })),
        );
      const result = await service.undo(String(JOIN), HQ_ACCESS, ACTOR);
      expect(result.replayed).toBe(true);
      expect(result.join.status).toBe('undone');
    });

    it('given category integrity is not active > then a later failure puts the brand back on the program', async () => {
      useLegacyWrites();
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );
      await expect(
        service.undo(String(JOIN), HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');
      expect(offerModel.updateOne).toHaveBeenLastCalledWith(
        {
          _id: PROGRAM,
          brand_id: null,
          status: 'pending_review',
          disabled: true,
        },
        { $set: { brand_id: SHOPEE } },
      );
      expect(joinModel.updateOne).toHaveBeenCalledWith(
        { _id: JOIN },
        {
          $set: { status: 'joined' },
          $unset: { undone_by: 1, undone_at: 1 },
        },
      );
    });

    it('given category integrity is not active and the program put-back matches nothing > then the record stays undone, as the program is (#5549)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        useLegacyWrites();
        activity.appendRequiredInTx.mockRejectedValueOnce(
          new Error('audit down'),
        );
        offerModel.updateOne
          .mockResolvedValueOnce({ matchedCount: 1 })
          .mockResolvedValueOnce({ matchedCount: 0 });

        await expect(
          service.undo(String(JOIN), HQ_ACCESS, ACTOR),
        ).rejects.toThrow('audit down');

        // The program put-back was tried, guarded, and matched nothing.
        expect(offerModel.updateOne).toHaveBeenLastCalledWith(
          {
            _id: PROGRAM,
            brand_id: null,
            status: 'pending_review',
            disabled: true,
          },
          { $set: { brand_id: SHOPEE } },
        );
        // So the record is not put back to joined.
        expect(joinModel.updateOne).not.toHaveBeenCalled();
        expect(warn.mock.calls.map(([m]) => String(m))).toEqual([
          `A put-back after a failed brand write matched nothing at undo ${String(JOIN)} of program ${String(PROGRAM)} (another writer changed it meanwhile); the write it undoes is left in place.`,
        ]);
      } finally {
        warn.mockRestore();
      }
    });
  });
});

let lastHash = '';
function hashOfLastCreate(): string {
  return lastHash;
}
