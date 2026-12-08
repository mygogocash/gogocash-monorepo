import { ConflictException, HttpException, Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import {
  ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE,
  adminV2BrandJoinBrandChangedMessage,
  adminV2BrandJoinUndoRoutedMessage,
} from '@gogocash/contracts';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { BrandJoinPort, JoinRow } from './brand-join.port';
import { BrandJoinService } from './brand-join.service';

/**
 * #6402 Part 38: `BrandJoinService` on a stub `BrandJoinPort`. The service
 * specs that run it through the adapter over model stand-ins pin what reaches
 * MongoDB; this one pins what crosses the port: ids as text and no BSON
 * value, the token of the run on every call inside the unit and none on a
 * read outside it, `null` before integrity v2, the put-backs newest first with
 * their log words, the answers the port gives and what the service makes of
 * them, and a duplicate key read as `DuplicateKeyError` and never as a store
 * code.
 */
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const PROGRAM = hexOf('6438a1', 1);
const SIBLING = hexOf('6438a1', 2);
const SHOPEE = hexOf('6438b2', 1);
const LAZADA = hexOf('6438b2', 2);
const JOIN = hexOf('6438c3', 1);
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const SESSION = { transaction: { isActive: true } } as unknown as ClientSession;
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const PORT_METHODS = [
  'joinByRequest',
  'joinById',
  'campaignRows',
  'brandById',
  'programsOfBrand',
  'programById',
  'countRoutesToProgram',
  'programState',
  'claimProgram',
  'holdCampaignRow',
  'touchLiveBrand',
  'createJoin',
  'releaseProgram',
  'markJoinUndone',
  'unclaimProgram',
  'discardJoin',
  'reclaimProgram',
  'reopenJoin',
] as const satisfies ReadonlyArray<keyof BrandJoinPort>;
// Every method of the port is stubbed: a method added to the port fails to compile here.
const everyMethodIsStubbed: Exclude<
  keyof BrandJoinPort,
  (typeof PORT_METHODS)[number]
> extends never
  ? true
  : never = true;
void everyMethodIsStubbed;

type StubPort = { [K in (typeof PORT_METHODS)[number]]: jest.Mock };

/** Board 4B's sample: one Shopee link on Involve Asia for three countries. */
const PROGRAM_ROW = {
  _id: PROGRAM,
  source: 'involve',
  offer_id: 7208,
  offer_name: 'Shopee - CPS',
  countries_iso: ['TH', 'SG', 'MY'],
  status: 'pending_review',
  disabled: true,
};
const SIBLING_ROW = { ...PROGRAM_ROW, _id: SIBLING, source: null };
const SHOPEE_ROW = {
  _id: SHOPEE,
  brand_name: 'Shopee',
  is_global: false,
  default_country: 'TH',
  disabled: false,
};
const JOINED: JoinRow = {
  _id: JOIN,
  request_id: 'join-12345678',
  payload_hash: 'hash',
  partner: 'involve',
  campaign_id: '7208',
  program_id: PROGRAM,
  brand_id: SHOPEE,
  brand_name: 'Shopee',
  countries: ['TH', 'SG', 'MY'],
  program_before: { brand_id: null, status: 'pending_review', disabled: true },
  status: 'joined',
  joined_by: ACTOR,
  joined_at: new Date('2026-11-04T03:00:00.000Z'),
  undone_by: null,
  undone_at: null,
};
const DTO = {
  partner: 'involve' as const,
  campaign_id: '7208',
  picks: ['TH', 'SG', 'MY'].map((country) => ({ country, brand_id: SHOPEE })),
  request_id: 'join-12345678',
};

function stubPort(): StubPort {
  return {
    joinByRequest: jest.fn().mockResolvedValue(null),
    joinById: jest.fn().mockResolvedValue(JOINED),
    campaignRows: jest.fn().mockResolvedValue([PROGRAM_ROW]),
    brandById: jest.fn().mockResolvedValue(SHOPEE_ROW),
    programsOfBrand: jest.fn().mockResolvedValue([]),
    programById: jest.fn().mockResolvedValue({
      _id: PROGRAM,
      brand_id: SHOPEE,
      status: 'pending_review',
      disabled: true,
      countries_iso: ['TH', 'SG', 'MY'],
    }),
    countRoutesToProgram: jest.fn().mockResolvedValue(0),
    programState: jest.fn().mockResolvedValue({
      _id: PROGRAM,
      brand_id: SHOPEE,
      status: 'approved',
      disabled: false,
    }),
    claimProgram: jest.fn().mockResolvedValue(true),
    holdCampaignRow: jest.fn().mockResolvedValue(true),
    touchLiveBrand: jest.fn().mockResolvedValue(true),
    createJoin: jest.fn().mockResolvedValue(JOIN),
    releaseProgram: jest.fn().mockResolvedValue(true),
    markJoinUndone: jest.fn(async (_id: string, by: unknown, at: Date) => ({
      ...JOINED,
      status: 'undone',
      undone_by: by,
      undone_at: at,
    })),
    unclaimProgram: jest.fn().mockResolvedValue(true),
    discardJoin: jest.fn().mockResolvedValue(undefined),
    reclaimProgram: jest.fn().mockResolvedValue(true),
    reopenJoin: jest.fn().mockResolvedValue(undefined),
  };
}

/** The paths of every BSON value in a value (an ObjectId, a Decimal128, ...). */
function bsonPaths(value: unknown, path = '$'): string[] {
  if (value === null || typeof value !== 'object') return [];
  if ('_bsontype' in value) return [path];
  return Object.entries(value).flatMap(([key, item]) =>
    bsonPaths(item, `${path}.${key}`),
  );
}

/** The status, code and message of a refusal. */
async function refusal(promise: Promise<unknown>) {
  const outcome = await Promise.allSettled([promise]);
  expect(outcome[0].status).toBe('rejected');
  const error = (outcome[0] as PromiseRejectedResult).reason;
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  const body = http.getResponse() as string | Record<string, unknown>;
  return {
    status: http.getStatus(),
    code: typeof body === 'object' ? body.code : undefined,
    message: typeof body === 'object' ? body.message : body,
  };
}

describe('BrandJoinService on BrandJoinPort (#6402 Part 38)', () => {
  let port: StubPort;
  let activity: { appendRequiredInTx: jest.Mock };
  let runToken: TransactionToken | undefined;
  let enforced: {
    withNormalWrite: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };
  let warn: jest.SpyInstance;

  const legacy = {
    withNormalWrite: jest.fn(({ legacy: run }: { legacy: () => unknown }) =>
      run(),
    ),
  };
  const serviceOn = (integrity: unknown) =>
    new BrandJoinService(
      port as unknown as BrandJoinPort,
      integrity as never,
      activity as never,
    );
  /** The order the port's methods were called in, by name. */
  const callOrder = (...names: Array<keyof StubPort>) =>
    names
      .flatMap((name) =>
        port[name].mock.invocationCallOrder.map((at) => [at, name] as const),
      )
      .sort(([a], [b]) => a - b)
      .map(([, name]) => name);

  beforeEach(() => {
    port = stubPort();
    activity = { appendRequiredInTx: jest.fn().mockResolvedValue(undefined) };
    runToken = undefined;
    enforced = {
      withNormalWrite: jest.fn(({ enforced: run }) => run()),
      withIntegrityMutationWithTx: jest.fn((work) => {
        // A fresh token for each run, as a run's token.
        runToken = mongoTokenFor(SESSION);
        return work(runToken);
      }),
    };
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  afterEach(() => {
    // Only text crosses the port, whatever the test did.
    for (const name of PORT_METHODS) {
      for (const args of port[name].mock.calls) {
        expect(bsonPaths(args)).toEqual([]);
      }
    }
  });

  describe('join', () => {
    it('reads outside the unit with no token, writes inside it with the run token, and audits in its session', async () => {
      const result = await serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR);

      expect(enforced.withIntegrityMutationWithTx).toHaveBeenCalledTimes(1);
      expect(port.joinByRequest).toHaveBeenCalledWith('join-12345678');
      expect(port.campaignRows).toHaveBeenCalledWith('involve', 7208);
      expect(port.brandById).toHaveBeenCalledWith(SHOPEE);
      expect(port.programsOfBrand).not.toHaveBeenCalled();
      expect(port.claimProgram).toHaveBeenCalledWith(
        PROGRAM,
        SHOPEE,
        {
          status: 'pending_review',
          disabled: true,
          countries_iso: ['TH', 'SG', 'MY'],
          countries: undefined,
          is_global: undefined,
        },
        runToken,
      );
      expect(port.touchLiveBrand).toHaveBeenCalledWith(SHOPEE, runToken);
      expect(port.createJoin).toHaveBeenCalledWith(
        {
          request_id: 'join-12345678',
          payload_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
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
          joined_at: expect.any(Date),
        },
        runToken,
      );
      expect(callOrder('claimProgram', 'touchLiveBrand', 'createJoin')).toEqual(
        ['claimProgram', 'touchLiveBrand', 'createJoin'],
      );
      expect(port.holdCampaignRow).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.join.applied',
          entity_id: SHOPEE,
          metadata: expect.objectContaining({
            join_id: JOIN,
            program_id: PROGRAM,
            brand_id: SHOPEE,
            program_after: { brand_id: SHOPEE },
          }),
        }),
        runToken,
      );
      for (const name of [
        'unclaimProgram',
        'discardJoin',
        'releaseProgram',
        'markJoinUndone',
        'reclaimProgram',
        'reopenJoin',
      ] as const) {
        expect(port[name]).not.toHaveBeenCalled();
      }
      expect(result).toMatchObject({
        replayed: false,
        join: {
          undo_id: JOIN,
          program_id: PROGRAM,
          brand_id: SHOPEE,
          status: 'joined',
          undone_at: null,
        },
      });
    });

    it('a campaign row whose brand is null is in no brand: it is joined, not held', async () => {
      port.campaignRows.mockResolvedValue([{ ...PROGRAM_ROW, brand_id: null }]);

      const result = await serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR);

      expect(result.replayed).toBe(false);
      expect(port.claimProgram).toHaveBeenCalledTimes(1);
      expect(port.createJoin).toHaveBeenCalledTimes(1);
    });

    it('a status or a switch of another type is read as none: the claim compares null and the record keeps null', async () => {
      port.campaignRows.mockResolvedValue([
        { ...PROGRAM_ROW, status: 7, disabled: 'yes' },
      ]);

      await serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR);

      expect(port.claimProgram.mock.calls[0][2]).toMatchObject({
        status: null,
        disabled: null,
      });
      expect(port.createJoin.mock.calls[0][0].program_before).toEqual({
        brand_id: null,
        status: null,
        disabled: null,
      });
    });

    it("holds the campaign's other row in the run, after the program and before the brand", async () => {
      port.campaignRows.mockResolvedValue([PROGRAM_ROW, SIBLING_ROW]);

      await serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR);

      expect(port.holdCampaignRow).toHaveBeenCalledTimes(1);
      expect(port.holdCampaignRow).toHaveBeenCalledWith(SIBLING, runToken);
      expect(
        callOrder('claimProgram', 'holdCampaignRow', 'touchLiveBrand'),
      ).toEqual(['claimProgram', 'holdCampaignRow', 'touchLiveBrand']);
    });

    it('a country team reads the programs of the brand to check its markets', async () => {
      const access: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH', 'SG', 'MY'] },
        countrySet: ['TH', 'SG', 'MY'],
      };

      await serviceOn(enforced).join(DTO, access, ACTOR);

      expect(port.programsOfBrand).toHaveBeenCalledWith(SHOPEE);
    });

    it.each([
      [
        'the program moved',
        'claimProgram',
        ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
      ],
      [
        'the other row was held',
        'holdCampaignRow',
        ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
      ],
      [
        'the brand went off',
        'touchLiveBrand',
        adminV2BrandJoinBrandChangedMessage('Shopee'),
      ],
    ] as const)(
      'given %s in the run > then 409 BRAND_JOIN_CHANGED, and nothing after it is written',
      async (_label, method, message) => {
        port.campaignRows.mockResolvedValue([PROGRAM_ROW, SIBLING_ROW]);
        port[method].mockResolvedValue(false);

        const r = await refusal(
          serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR),
        );

        expect(r).toEqual({ status: 409, code: 'BRAND_JOIN_CHANGED', message });
        expect(port.createJoin).not.toHaveBeenCalled();
        expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
      },
    );

    it('before integrity v2 every write gets null, and a failure puts back newest first: the record, then the program', async () => {
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );

      await expect(
        serviceOn(legacy).join(DTO, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');

      expect(port.claimProgram.mock.calls[0][3]).toBeNull();
      expect(port.touchLiveBrand).toHaveBeenCalledWith(SHOPEE, null);
      expect(port.createJoin.mock.calls[0][1]).toBeNull();
      expect(activity.appendRequiredInTx.mock.calls[0][1]).toBeNull();
      expect(port.discardJoin).toHaveBeenCalledWith(JOIN);
      expect(port.unclaimProgram).toHaveBeenCalledWith(PROGRAM, SHOPEE, {
        status: 'pending_review',
        disabled: true,
      });
      expect(callOrder('discardJoin', 'unclaimProgram')).toEqual([
        'discardJoin',
        'unclaimProgram',
      ]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('before integrity v2, a put-back of the program that matches nothing is logged by its ids', async () => {
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );
      port.unclaimProgram.mockResolvedValue(false);

      await expect(
        serviceOn(legacy).join(DTO, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');

      expect(port.discardJoin).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.map(([m]) => String(m))).toEqual([
        `A put-back after a failed brand write matched nothing at join ${PROGRAM} into brand ${SHOPEE} (another writer changed it meanwhile); the write it undoes is left in place.`,
      ]);
    });

    it('a duplicate key (DuplicateKeyError) with a winner of the request id answers the winner', async () => {
      port.createJoin.mockImplementationOnce(async (record) => {
        port.joinByRequest.mockResolvedValue({
          ...JOINED,
          payload_hash: record.payload_hash,
        });
        throw new DuplicateKeyError();
      });

      const result = await serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR);

      expect(result).toMatchObject({ replayed: true, join: { undo_id: JOIN } });
      expect(port.joinByRequest).toHaveBeenCalledTimes(2);
    });

    it('a duplicate key (DuplicateKeyError) with no winner is 409 BRAND_JOIN_CHANGED', async () => {
      port.createJoin.mockRejectedValue(new DuplicateKeyError());

      const r = await refusal(serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR));

      expect(r).toEqual({
        status: 409,
        code: 'BRAND_JOIN_CHANGED',
        message: ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
      });
    });

    it('any other error with no winner leaves as it came: a store code is never read as a duplicate', async () => {
      const raw = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      port.createJoin.mockRejectedValue(raw);

      const outcome = await Promise.allSettled([
        serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR),
      ]);

      expect((outcome[0] as PromiseRejectedResult).reason).toBe(raw);
    });

    it('the winner is looked for first, whatever the error: a store error with a winner answers the winner', async () => {
      port.createJoin.mockImplementationOnce(async (record) => {
        port.joinByRequest.mockResolvedValue({
          ...JOINED,
          payload_hash: record.payload_hash,
        });
        throw new Error('mongo down');
      });

      await expect(
        serviceOn(enforced).join(DTO, HQ_ACCESS, ACTOR),
      ).resolves.toMatchObject({ replayed: true });
    });
  });

  describe('undo', () => {
    it('reads outside the unit with no token, works inside it with the run token, and audits in its session', async () => {
      const result = await serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR);

      expect(port.joinById).toHaveBeenCalledTimes(1);
      expect(port.joinById).toHaveBeenCalledWith(JOIN);
      expect(port.programById).toHaveBeenCalledWith(PROGRAM);
      expect(port.brandById).not.toHaveBeenCalled();
      expect(port.countRoutesToProgram).toHaveBeenCalledWith(
        SHOPEE,
        PROGRAM,
        runToken,
      );
      // The state the join kept, and the countries this Undo read.
      expect(port.releaseProgram).toHaveBeenCalledWith(
        PROGRAM,
        SHOPEE,
        {
          status: 'pending_review',
          disabled: true,
          countries_iso: ['TH', 'SG', 'MY'],
          countries: undefined,
          is_global: undefined,
        },
        runToken,
      );
      expect(port.markJoinUndone).toHaveBeenCalledWith(
        JOIN,
        { id: ACTOR.id, label: ACTOR.label },
        expect.any(Date),
        runToken,
      );
      expect(
        callOrder('countRoutesToProgram', 'releaseProgram', 'markJoinUndone'),
      ).toEqual(['countRoutesToProgram', 'releaseProgram', 'markJoinUndone']);
      expect(port.programState).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.join.undone',
          entity_id: SHOPEE,
          metadata: expect.objectContaining({
            join_id: JOIN,
            program_id: PROGRAM,
            brand_id: SHOPEE,
            program_before: { brand_id: SHOPEE },
            program_after: { brand_id: null },
          }),
        }),
        runToken,
      );
      expect(result).toMatchObject({
        replayed: false,
        join: { undo_id: JOIN, status: 'undone' },
      });
    });

    it('an Undo by a country team reads the brand and its programs to check its markets', async () => {
      port.joinById.mockResolvedValue({ ...JOINED, countries: ['TH'] });
      port.programById.mockResolvedValue({
        _id: PROGRAM,
        brand_id: SHOPEE,
        status: 'pending_review',
        disabled: true,
        countries_iso: ['TH'],
      });

      await serviceOn(enforced).undo(JOIN, TH_ONLY, ACTOR);

      expect(port.brandById).toHaveBeenCalledWith(SHOPEE);
      expect(port.programsOfBrand).toHaveBeenCalledWith(SHOPEE);
    });

    it('a program Undo finds gone is released by its record alone (each value read as none)', async () => {
      port.programById.mockResolvedValue(null);

      await serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR);

      expect(port.releaseProgram.mock.calls[0][2]).toEqual({
        status: 'pending_review',
        disabled: true,
        countries_iso: undefined,
        countries: undefined,
        is_global: undefined,
      });
    });

    it('a route of the brand to the program refuses it with a 409 that names the brand, writing nothing', async () => {
      port.countRoutesToProgram.mockResolvedValue(1);

      const r = await refusal(serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR));

      expect(r).toEqual({
        status: 409,
        code: 'BRAND_JOIN_UNDO_CHANGED',
        message: adminV2BrandJoinUndoRoutedMessage('Shopee'),
      });
      expect(port.releaseProgram).not.toHaveBeenCalled();
      expect(port.markJoinUndone).not.toHaveBeenCalled();
    });

    it.each([
      [
        'in another brand',
        { _id: PROGRAM, brand_id: LAZADA },
        ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
      ],
      ['in no brand', { _id: PROGRAM }, ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE],
      ['gone', null, ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE],
      [
        'in the brand, but changed',
        { _id: PROGRAM, brand_id: SHOPEE, status: 'approved' },
        ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE,
      ],
    ] as const)(
      'a program no longer as joined, now %s, is read again in the run and refused with the matching words',
      async (_label, now, message) => {
        port.releaseProgram.mockResolvedValue(false);
        port.programState.mockResolvedValue(now);

        const r = await refusal(
          serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR),
        );

        expect(r).toEqual({
          status: 409,
          code: 'BRAND_JOIN_UNDO_CHANGED',
          message,
        });
        expect(port.programState).toHaveBeenCalledWith(PROGRAM, runToken);
        expect(port.markJoinUndone).not.toHaveBeenCalled();
      },
    );

    it('a record another Undo finished first: the mark answers null, and the join is answered as that Undo left it', async () => {
      port.markJoinUndone.mockResolvedValue(null);
      port.joinById.mockResolvedValueOnce(JOINED).mockResolvedValueOnce({
        ...JOINED,
        status: 'undone',
        undone_at: new Date(),
      });

      const result = await serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR);

      expect(result).toMatchObject({
        replayed: true,
        join: { status: 'undone' },
      });
      expect(port.joinById).toHaveBeenCalledTimes(2);
      expect(port.joinById).toHaveBeenLastCalledWith(JOIN);
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('a record already undone is answered as it is, with no unit', async () => {
      port.joinById.mockResolvedValue({ ...JOINED, status: 'undone' });

      const result = await serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR);

      expect(result.replayed).toBe(true);
      expect(enforced.withNormalWrite).not.toHaveBeenCalled();
      expect(port.programById).not.toHaveBeenCalled();
    });

    it('before integrity v2 every call gets null, and a failure after the mark puts the program back, then reopens the record', async () => {
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );

      await expect(
        serviceOn(legacy).undo(JOIN, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');

      expect(port.countRoutesToProgram.mock.calls[0][2]).toBeNull();
      expect(port.releaseProgram.mock.calls[0][3]).toBeNull();
      expect(port.markJoinUndone.mock.calls[0][3]).toBeNull();
      expect(port.reclaimProgram).toHaveBeenCalledWith(PROGRAM, SHOPEE, {
        status: 'pending_review',
        disabled: true,
      });
      expect(port.reopenJoin).toHaveBeenCalledWith(JOIN);
      expect(callOrder('reclaimProgram', 'reopenJoin')).toEqual([
        'reclaimProgram',
        'reopenJoin',
      ]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('before integrity v2, a failure before the mark puts the program back and leaves the record alone', async () => {
      port.markJoinUndone.mockRejectedValue(new Error('mongo down'));

      await expect(
        serviceOn(legacy).undo(JOIN, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('mongo down');

      expect(port.reclaimProgram).toHaveBeenCalledTimes(1);
      expect(port.reopenJoin).not.toHaveBeenCalled();
    });

    it('before integrity v2, a put-back that matches nothing leaves the record undone and is logged by its ids', async () => {
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );
      port.reclaimProgram.mockResolvedValue(false);

      await expect(
        serviceOn(legacy).undo(JOIN, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');

      expect(port.reopenJoin).not.toHaveBeenCalled();
      expect(warn.mock.calls.map(([m]) => String(m))).toEqual([
        `A put-back after a failed brand write matched nothing at undo ${JOIN} of program ${PROGRAM} (another writer changed it meanwhile); the write it undoes is left in place.`,
      ]);
    });

    it('a refusal in the run that is not a conflict is not answered from a re-read', async () => {
      port.countRoutesToProgram.mockRejectedValue(new Error('mongo down'));

      await expect(
        serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('mongo down');
      expect(port.joinById).toHaveBeenCalledTimes(1);
    });

    it('a conflict whose re-read finds the record still joined is the conflict itself', async () => {
      port.markJoinUndone.mockResolvedValue(null);

      const outcome = await Promise.allSettled([
        serviceOn(enforced).undo(JOIN, HQ_ACCESS, ACTOR),
      ]);

      expect((outcome[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
      expect(port.joinById).toHaveBeenCalledTimes(2);
    });
  });
});
