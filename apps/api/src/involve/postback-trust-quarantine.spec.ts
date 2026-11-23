import { Logger } from '@nestjs/common';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from 'src/ops-alert/partner-order-notice';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import {
  PREDATES_MINT_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
} from './postback-attribution';

// #3107 D36: a test that pins the earlier postback rule sets the brake off
// itself; every other test runs with the guard on, as production does.
afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

/**
 * SEC-9 — postback amounts and dates were trusted as sent.
 *
 * A postback is authenticated by one shared token per network. Anyone holding
 * it (or a network sending bad data) could:
 *
 *  - backdate `datetime_conversion` before the Max cap disclosure, so the row
 *    escaped the cap, even for a member whose tracking link is a day old;
 *  - send a conversion we had never seen, already `approved`, and it went
 *    straight into the withdrawable balance.
 *
 * Both are now held (`conversion_status: quarantined`, which no balance query
 * matches). A held Involve approval is released by the daily authoritative
 * pull, which reads Involve's API with our own credentials; anything else by
 * the admin Release button.
 */
describe('postback trust quarantine (SEC-9)', () => {
  const HEX24 = '68bf99fed9667685c1637607';
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Involve sends server-local "YYYY-MM-DD HH:MM:SS"; the mapper parses it back as local time. */
  const involveStamp = (at: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
      `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
      `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
    );
  };

  let existingRow: Record<string, unknown> | null;
  let firstMintAt: Date | null | undefined;

  const conversionModel = {
    // A Mongoose query also reads `.lean()` straight off `findOne` (the #3107
    // D3-B partner-reversal read does); both surfaces return the same row.
    findOne: jest.fn(() => ({
      lean: jest.fn(async () => existingRow),
      select: jest.fn(() => ({
        lean: jest.fn(async () => existingRow),
      })),
    })),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  // The catalogue knows offer 10 under merchant 77, and no manual offer is
  // bound to it (a manual binding changes how attribution is proven).
  const offerModel = {
    findOne: jest.fn((filter: { source?: unknown }) => ({
      select: jest.fn(() => ({
        lean: jest.fn(async () =>
          filter?.source === 'manual' ? null : { merchant_id: 77 },
        ),
      })),
    })),
  };
  const deeplinkModel = {
    exists: jest.fn(async () => ({ _id: 'mint' })),
    findOne: jest.fn(() => ({
      sort: jest.fn(() => ({
        select: jest.fn(() => ({
          lean: jest.fn(async () =>
            firstMintAt === null
              ? null
              : {
                  _id: 'mint',
                  ...(firstMintAt ? { createdAt: firstMintAt } : {}),
                },
          ),
        })),
      })),
    })),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };
  const lifecycle = {
    ingest: jest.fn(async () => ({
      outcome: 'applied',
      transition_version: 1,
    })),
  };

  const service = () =>
    new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
    );

  /** What the lifecycle was asked to persist. */
  const persisted = () =>
    (
      lifecycle.ingest.mock.calls[
        lifecycle.ingest.mock.calls.length - 1
      ] as unknown as [Record<string, unknown>]
    )[0];

  const involvePostback = (over: Record<string, string> = {}) =>
    service().upsertFromPostback({
      conversion_id: '9101',
      offer_id: '10',
      offer_name: 'Shop',
      datetime_conversion: involveStamp(new Date(Date.now() - 2 * DAY_MS)),
      status: 'pending',
      payout: '5',
      sale_amount: '100',
      aff_sub: `user_id:${HEX24}`,
      ...over,
    });

  const networkPostback = (
    source: 'optimise' | 'accesstrade',
    over: Record<string, unknown> = {},
  ) =>
    service().upsertFromNetworkPostback(
      {
        conversion_id: 5151,
        provider_conversion_id: `${source}-1`,
        source,
        offer_id: 10,
        offer_name: 'Shop',
        merchant_id: 77,
        conversion_status: 'pending',
        datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        aff_sub1: `user_id:${HEX24}`,
        ...over,
      },
      source,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    existingRow = null;
    // A link minted 30 days ago: every default postback date is after it.
    firstMintAt = new Date(Date.now() - 30 * DAY_MS);
  });

  describe('first-seen approval (Involve)', () => {
    it('given a conversion we have never seen that arrives already approved > then it is held, not credited', async () => {
      await involvePostback({ status: 'approved' });

      const row = persisted();
      expect(row.conversion_status).toBe('quarantined');
      expect(row.flag_reason).toBe(UNCONFIRMED_FIRST_APPROVAL_REASON);
      // Release restores exactly this; it must be what the network said.
      expect(
        (row.raw as Record<string, unknown>).original_conversion_status,
      ).toBe('approved');
    });

    it('given a first-seen pending conversion > then it is recorded as pending', async () => {
      await involvePostback({ status: 'pending' });

      expect(persisted().conversion_status).toBe('pending');
    });

    it('given the D36 brake is off and an approval for a conversion already recorded as pending > then it is credited normally', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      existingRow = { conversion_status: 'pending' };

      await involvePostback({ status: 'approved' });

      expect(persisted().conversion_status).toBe('approved');
    });

    it('given a second approved postback for a conversion held as an unconfirmed approval > then it stays held', async () => {
      // Without this, replaying the forged postback once would release it.
      existingRow = {
        conversion_status: 'quarantined',
        flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      };

      await involvePostback({ status: 'approved' });

      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(UNCONFIRMED_FIRST_APPROVAL_REASON);
    });

    it('given the daily authoritative pull for a held conversion > then the network status is applied', async () => {
      existingRow = {
        conversion_status: 'quarantined',
        flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      };

      await service().upsertFromAuthoritativePull(
        {
          conversion_id: 9101,
          offer_id: 10,
          merchant_id: 77,
          offer_name: 'Shop',
          conversion_status: 'approved',
          datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
          currency: 'THB',
          sale_amount: 100,
          payout: 5,
          aff_sub1: `user_id:${HEX24}`,
        },
        'involve',
      );

      expect(persisted().conversion_status).toBe('approved');
    });

    it.each(['optimise', 'accesstrade'] as const)(
      'given a first-seen approved %s postback > then it is not held, because no pull exists to release it',
      async (source) => {
        await networkPostback(source, { conversion_status: 'approved' });

        expect(persisted().conversion_status).toBe('approved');
      },
    );
  });

  describe('dated before the tracking link (all networks)', () => {
    it('given an Involve postback dated days before the member first got the link > then it is held', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);

      await involvePostback({
        status: 'pending',
        datetime_conversion: involveStamp(new Date(Date.now() - 200 * DAY_MS)),
      });

      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
    });

    it('given a backdated approved Involve postback > then the stronger reason wins', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);

      await involvePostback({
        status: 'approved',
        datetime_conversion: involveStamp(new Date(Date.now() - 200 * DAY_MS)),
      });

      expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
    });

    it('given a date within a day before the link > then it is accepted (timezone and clock tolerance)', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);

      await involvePostback({
        datetime_conversion: involveStamp(
          new Date(Date.now() - 10 * DAY_MS - 20 * 60 * 60 * 1000),
        ),
      });

      expect(persisted().conversion_status).toBe('pending');
    });

    it('given a link row with no createdAt (legacy) > then the date is not judged', async () => {
      firstMintAt = undefined;

      await involvePostback({
        datetime_conversion: involveStamp(new Date(Date.now() - 200 * DAY_MS)),
      });

      expect(persisted().conversion_status).toBe('pending');
    });

    it.each(['optimise', 'accesstrade'] as const)(
      'given a %s postback dated before the link > then it is held',
      async (source) => {
        firstMintAt = new Date(Date.now() - 10 * DAY_MS);

        await networkPostback(source, {
          datetime_conversion: new Date('2026-01-01T00:00:00.000Z'),
        });

        expect(persisted().conversion_status).toBe('quarantined');
        expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
      },
    );

    it('given a later postback that moves the date forward for a held row > then it stays held', async () => {
      existingRow = {
        conversion_status: 'quarantined',
        flag_reason: PREDATES_MINT_REASON,
      };

      await networkPostback('accesstrade', {
        conversion_status: 'approved',
        datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
      });

      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
    });

    it('given a row an operator already reviewed and released > then a replay is skipped and writes nothing', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'pending',
        flag_reason: PREDATES_MINT_REASON,
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'ops@gogocash.co',
          reason: PREDATES_MINT_REASON,
        },
        raw: { released_at: '2026-10-17T00:00:00.000Z' },
      };

      await expect(
        involvePostback({
          status: 'approved',
          datetime_conversion: involveStamp(
            new Date(Date.now() - 200 * DAY_MS),
          ),
        }),
      ).resolves.toBe('skipped');

      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a row released before the receipt existed, which carries only a raw copy > then a backdated approval is held again (#3108)', async () => {
      // A postback writes `raw`, so a released_at there proves no release. The
      // date judgement stands until a receipt is written.
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'pending',
        flag_reason: PREDATES_MINT_REASON,
        raw: { released_at: '2026-10-17T00:00:00.000Z' },
      };

      await involvePostback({
        status: 'approved',
        datetime_conversion: involveStamp(new Date(Date.now() - 200 * DAY_MS)),
      });

      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
    });

    it('given a row whose hold the receipt released > then a backdated approval is skipped and writes nothing (#3108)', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'pending',
        flag_reason: PREDATES_MINT_REASON,
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'authoritative_pull',
          reason: PREDATES_MINT_REASON,
        },
      };

      await expect(
        involvePostback({
          status: 'approved',
          datetime_conversion: involveStamp(
            new Date(Date.now() - 200 * DAY_MS),
          ),
        }),
      ).resolves.toBe('skipped');

      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a row whose hold the receipt released > then a backdated Involve rejection lands, not held as predates_mint (#3108)', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'pending',
        flag_reason: PREDATES_MINT_REASON,
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'authoritative_pull',
          reason: PREDATES_MINT_REASON,
        },
      };

      await involvePostback({
        status: 'rejected',
        datetime_conversion: involveStamp(new Date(Date.now() - 200 * DAY_MS)),
      });

      expect(persisted()).toMatchObject({ conversion_status: 'rejected' });
      expect(persisted().flag_reason).not.toBe(PREDATES_MINT_REASON);
    });

    it('given a row whose hold the receipt released > then a backdated accesstrade rejection lands, not held as predates_mint (#3108)', async () => {
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'pending',
        flag_reason: PREDATES_MINT_REASON,
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'authoritative_pull',
          reason: PREDATES_MINT_REASON,
        },
      };

      await networkPostback('accesstrade', {
        conversion_status: 'rejected',
        datetime_conversion: new Date(Date.now() - 200 * DAY_MS),
      });

      expect(persisted()).toMatchObject({ conversion_status: 'rejected' });
      expect(persisted().flag_reason).not.toBe(PREDATES_MINT_REASON);
    });
  });

  /*
   * Review findings on the first cut. Each case is a way a hold could be
   * lifted, or a release lost, without anyone reviewing it.
   */
  describe('holds and releases survive later writes', () => {
    it('given a held row and a replay that trips another quarantine > then the hold reason is kept, so a clean replay cannot slip past it', async () => {
      // Without this the legacy writer overwrote flag_reason with
      // amount_out_of_range, and the next clean approved postback found a
      // quarantine it did not recognise and passed.
      existingRow = {
        conversion_status: 'quarantined',
        flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      };

      await involvePostback({ status: 'approved', payout: '100000000' });

      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(UNCONFIRMED_FIRST_APPROVAL_REASON);
      expect(
        (persisted().raw as Record<string, unknown>).original_flag_reason,
      ).toBe('amount_out_of_range');
    });

    it('given a row an operator released > then the release record is carried onto the next write, the pull, so it still counts afterwards', async () => {
      // The writer replaces `raw` wholesale, so a write that drops the stamp
      // forgets the release. A postback no longer writes a released row (it is
      // skipped), so the next write that must keep the stamp is the pull's.
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'approved',
        flag_reason: PREDATES_MINT_REASON,
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'ops@gogocash.co',
          reason: PREDATES_MINT_REASON,
        },
        raw: {
          released_at: '2026-10-17T00:00:00.000Z',
          released_by: 'ops@gogocash.co',
          released_from_status: 'quarantined',
          release_note: 'checked with Involve',
        },
      };

      await service().upsertFromAuthoritativePull(
        {
          conversion_id: 9101,
          offer_id: 10,
          merchant_id: 77,
          offer_name: 'Shop',
          conversion_status: 'approved',
          datetime_conversion: new Date(Date.now() - 200 * DAY_MS),
          currency: 'THB',
          sale_amount: 100,
          payout: 5,
          aff_sub1: `user_id:${HEX24}`,
        },
        'involve',
      );

      expect(persisted().conversion_status).toBe('approved');
      expect(persisted().raw).toEqual(
        expect.objectContaining({
          released_at: '2026-10-17T00:00:00.000Z',
          released_by: 'ops@gogocash.co',
          released_from_status: 'quarantined',
          release_note: 'checked with Involve',
        }),
      );
    });

    it('given a row released before the receipt existed > then a postback write carries the release record forward', async () => {
      // Every release in production so far has only the raw copy, no receipt.
      // A postback is not skipped for such a row, and its write replaces `raw`
      // wholesale, so the release record must be carried onto that write.
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);
      existingRow = {
        conversion_status: 'pending',
        flag_reason: PREDATES_MINT_REASON,
        raw: {
          released_at: '2026-10-17T00:00:00.000Z',
          released_by: 'ops@gogocash.co',
          released_from_status: 'quarantined',
          release_note: 'checked with Involve',
        },
      };

      await involvePostback({
        status: 'approved',
        datetime_conversion: involveStamp(new Date(Date.now() - 200 * DAY_MS)),
      });

      expect(persisted().raw).toEqual(
        expect.objectContaining({
          released_at: '2026-10-17T00:00:00.000Z',
          released_by: 'ops@gogocash.co',
          released_from_status: 'quarantined',
          release_note: 'checked with Involve',
        }),
      );
    });

    const pull = () =>
      service().upsertFromAuthoritativePull(
        {
          conversion_id: 9101,
          offer_id: 10,
          merchant_id: 77,
          offer_name: 'Shop',
          conversion_status: 'approved',
          datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
          currency: 'THB',
          sale_amount: 100,
          payout: 5,
          aff_sub1: `user_id:${HEX24}`,
        },
        'involve',
      );

    it('given the pull confirms a held conversion > then it is unflagged and the confirmation is recorded, so quest scoring counts it', async () => {
      // The quest scorer refuses any row with flagged: true. Admin release
      // already clears it; a pull confirmation must too.
      existingRow = {
        conversion_status: 'quarantined',
        flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
      };

      await pull();

      expect(persisted().conversion_status).toBe('approved');
      expect(persisted().flagged).toBe(false);
      expect(persisted().raw).toEqual(
        expect.objectContaining({
          released_by: 'authoritative_pull',
          released_from_status: 'quarantined',
          released_at: expect.any(String),
        }),
      );
      expect(persisted().hold_release).toEqual({
        by: 'authoritative_pull',
        reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
        at: expect.any(Date),
      });
    });

    it('given the pull for a conversion that was never held > then it does not touch the flag', async () => {
      existingRow = { conversion_status: 'pending' };

      await pull();

      expect(persisted()).not.toHaveProperty('flagged');
      expect(persisted().raw).not.toHaveProperty('released_by');
      expect(persisted()).not.toHaveProperty('hold_release');
    });

    it('given an Optimise postback whose old 31-bit id collides with a held row of another conversion > then it is judged on its own', async () => {
      // #3110: the id lookup and the trust read both match the network's own
      // id, so the held row of Optimise order 'optimise-OTHER' is never read
      // for order 'optimise-1', whatever conversion_id the two share.
      const heldOther = {
        conversion_id: 5151,
        provider_conversion_id: 'optimise-OTHER',
        conversion_status: 'quarantined',
        flag_reason: PREDATES_MINT_REASON,
      };
      const defaultFindOne = conversionModel.findOne.getMockImplementation();
      conversionModel.findOne.mockImplementation(((filter: {
        provider_conversion_id?: unknown;
      }) => ({
        select: jest.fn(() => ({
          lean: jest.fn(async () =>
            filter.provider_conversion_id === undefined ||
            filter.provider_conversion_id === 'optimise-OTHER'
              ? heldOther
              : null,
          ),
        })),
      })) as never);
      try {
        await networkPostback('optimise');
      } finally {
        conversionModel.findOne.mockImplementation(defaultFindOne as never);
      }

      expect(persisted().conversion_status).toBe('pending');
      const reads = conversionModel.findOne.mock.calls.map(
        (call) => (call as unknown as [Record<string, unknown>])[0],
      );
      expect(reads.length).toBeGreaterThanOrEqual(2);
      for (const filter of reads.slice(0, 2)) {
        expect(filter).toMatchObject({
          source: 'optimise',
          provider_conversion_id: 'optimise-1',
        });
      }
    });
  });

  describe('#3107 D36: only the daily pull approves (Involve)', () => {
    const BRAKE = 'INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED';
    let noteSpy: { mockRestore: () => void } | undefined;

    beforeEach(() => {
      delete process.env[BRAKE];
    });
    afterEach(() => {
      delete process.env[BRAKE];
      noteSpy?.mockRestore();
      noteSpy = undefined;
    });

    /** Writes that would approve an order or mark it paid. */
    const partnerSignalWrites = () =>
      conversionModel.updateOne.mock.calls.filter((call) => {
        const update = (call as unknown[])[1] as
          { $set?: Record<string, unknown> } | undefined;
        const set = update?.$set ?? {};
        return (
          'partner_status' in set ||
          'partner_paid_at' in set ||
          'partner_approved_at' in set
        );
      });

    const expectNothingWritten = () => {
      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(partnerSignalWrites()).toEqual([]);
    };

    it('given an approval for an order stored as pending > then nothing is written and it waits for the pull', async () => {
      existingRow = { conversion_status: 'pending' };

      await expect(involvePostback({ status: 'approved' })).resolves.toBe(
        'skipped',
      );
      expectNothingWritten();
    });

    it('given the paid word for an order stored as approved > then no partner word or paid time is written', async () => {
      existingRow = { conversion_status: 'approved' };

      await expect(involvePostback({ status: 'paid' })).resolves.toBe(
        'skipped',
      );
      expectNothingWritten();
    });

    it('given the paid word for an order stored as pending > then nothing is written', async () => {
      existingRow = { conversion_status: 'pending' };

      await expect(involvePostback({ status: 'paid' })).resolves.toBe(
        'skipped',
      );
      expectNothingWritten();
    });

    it.each([
      ['stored as processing', { conversion_status: 'processing' }],
      ['stored as rejected', { conversion_status: 'rejected' }],
      [
        'held for attribution',
        {
          conversion_status: 'quarantined',
          flag_reason: 'unmatched_attribution',
        },
      ],
      ['stored with no status', { conversion_status: '' }],
    ] as const)(
      'given an approval for an order %s > then nothing is written',
      async (_label, row) => {
        existingRow = { ...row };

        await expect(involvePostback({ status: 'approved' })).resolves.toBe(
          'skipped',
        );
        expectNothingWritten();
      },
    );

    it('given a refused postback > then the notice log records it as dropped, postback_awaits_pull', async () => {
      const spy = jest.spyOn(
        ConversionIngestService.prototype as unknown as {
          noteInvolveNotice: (input: unknown) => void;
        },
        'noteInvolveNotice',
      );
      noteSpy = spy;
      existingRow = { conversion_status: 'pending' };

      await expect(involvePostback({ status: 'approved' })).resolves.toBe(
        'skipped',
      );
      expect(spy.mock.calls).toEqual([
        [
          {
            outcome: 'dropped',
            reason: 'postback_awaits_pull',
            conversion_id: 9101,
            offer_id: 10,
          },
        ],
      ]);
    });

    describe('the postback_awaits_pull log line and notice (#4483 review)', () => {
      let warn: jest.SpyInstance;
      beforeEach(() => {
        warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
      });
      afterEach(() => {
        warn.mockRestore();
      });

      /** The `postback_awaits_pull` lines this ingest logged. */
      const awaitsPullLines = () =>
        warn.mock.calls
          .map((call) => String((call as unknown[])[0]))
          .filter((line) => line.startsWith('postback_awaits_pull '));

      it('given an approval for an order stored as pending > then it logs the one line the rollout check greps', async () => {
        existingRow = { conversion_status: 'pending' };

        await expect(involvePostback({ status: 'approved' })).resolves.toBe(
          'skipped',
        );
        expect(awaitsPullLines()).toEqual([
          'postback_awaits_pull source=involve conversion_id=9101 stored_status=pending paid_word=no',
        ]);
      });

      it("given Involve's paid word for an order stored as approved > then the line says paid_word=yes", async () => {
        existingRow = { conversion_status: 'approved' };

        await expect(involvePostback({ status: 'paid' })).resolves.toBe(
          'skipped',
        );
        expect(awaitsPullLines()).toEqual([
          'postback_awaits_pull source=involve conversion_id=9101 stored_status=approved paid_word=yes',
        ]);
      });

      it('given an approval for an order stored with no status > then the line says stored_status=none', async () => {
        existingRow = { conversion_status: '' };

        await expect(involvePostback({ status: 'approved' })).resolves.toBe(
          'skipped',
        );
        expect(awaitsPullLines()).toEqual([
          'postback_awaits_pull source=involve conversion_id=9101 stored_status=none paid_word=no',
        ]);
      });

      it.each([
        [
          'a pending notice for an order stored as pending',
          'pending',
          undefined,
        ],
        ['an approval with the brake set to false', 'approved', 'false'],
      ] as const)(
        'given %s > then it logs no postback_awaits_pull line',
        async (_label, status, brake) => {
          if (brake !== undefined) {
            process.env[BRAKE] = brake;
          }
          existingRow = { conversion_status: 'pending' };

          await expect(involvePostback({ status })).resolves.toBe('upserted');
          expect(awaitsPullLines()).toEqual([]);
        },
      );

      it('given a refused postback > then its notice reason is the code the daily ops report counts', async () => {
        const spy = jest.spyOn(
          ConversionIngestService.prototype as unknown as {
            noteInvolveNotice: (input: unknown) => void;
          },
          'noteInvolveNotice',
        );
        noteSpy = spy;
        existingRow = { conversion_status: 'pending' };

        await expect(involvePostback({ status: 'approved' })).resolves.toBe(
          'skipped',
        );
        expect(
          spy.mock.calls.map(
            (call) => (call[0] as { reason?: unknown }).reason,
          ),
        ).toEqual([POSTBACK_AWAITS_PULL_NOTICE_REASON]);
      });
    });

    it.each(['FALSE', '0', 'off', ''])(
      'given the brake set to %p > then the guard stays on',
      async (value) => {
        process.env[BRAKE] = value;
        existingRow = { conversion_status: 'pending' };

        await expect(involvePostback({ status: 'approved' })).resolves.toBe(
          'skipped',
        );
        expectNothingWritten();
      },
    );

    it('given the brake set to false > then a postback approves a stored pending order and records paid, as before D36', async () => {
      process.env[BRAKE] = 'false';
      existingRow = { conversion_status: 'pending' };

      await expect(involvePostback({ status: 'paid' })).resolves.toBe(
        'upserted',
      );
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('approved');
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ conversion_id: 9101, partner_paid_at: null }),
        { $set: { partner_paid_at: expect.any(Date) } },
      );
    });

    it('given a pending notice for an order stored as pending > then it is written as before', async () => {
      existingRow = { conversion_status: 'pending' };

      await expect(involvePostback({ status: 'pending' })).resolves.toBe(
        'upserted',
      );
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('pending');
    });

    it('given a rejection for an order stored as pending > then it is written as before', async () => {
      existingRow = { conversion_status: 'pending' };

      await involvePostback({ status: 'rejected' });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('rejected');
    });

    it('given an approval an earlier guard holds (dated before the tracking link) > then the hold is written, since holding is not approving', async () => {
      existingRow = { conversion_status: 'pending' };
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);

      await involvePostback({
        status: 'approved',
        datetime_conversion: involveStamp(new Date(Date.now() - 40 * DAY_MS)),
      });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
    });

    it('given a first-seen order with the paid word > then it is stored, held as an unconfirmed first approval', async () => {
      await involvePostback({ status: 'paid' });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(UNCONFIRMED_FIRST_APPROVAL_REASON);
    });

    it('given an Optimise postback that approves an order stored as pending > then it is written as before (D36 is Involve only)', async () => {
      existingRow = { conversion_id: 5151, conversion_status: 'pending' };

      await networkPostback('optimise', { conversion_status: 'approved' });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('approved');
    });

    it('given the daily pull reads paid for an order stored as pending > then it applies and records the paid word', async () => {
      existingRow = { conversion_status: 'pending' };

      await service().upsertFromAuthoritativePull(
        {
          conversion_id: 9101,
          offer_id: 10,
          merchant_id: 77,
          offer_name: 'Shop',
          conversion_status: 'paid',
          datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
          currency: 'THB',
          sale_amount: 100,
          payout: 5,
          aff_sub1: `user_id:${HEX24}`,
        },
        'involve',
      );

      expect(persisted().conversion_status).toBe('approved');
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          conversion_id: 9101,
          partner_status: { $ne: 'paid' },
        }),
        { $set: { partner_status: 'paid' } },
      );
    });
  });

  describe('#3107: a postback cannot change an order stored as approved (Involve, #4483 follow-up 3)', () => {
    const BRAKE = 'INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED';
    const LOCK = 'CASHBACK_LOCK_ENABLED';
    let warnSpy: jest.SpyInstance | undefined;
    let noteSpy: { mockRestore: () => void } | undefined;

    beforeEach(() => {
      delete process.env[BRAKE];
      delete process.env[LOCK];
      warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => {
      delete process.env[BRAKE];
      delete process.env[LOCK];
      warnSpy?.mockRestore();
      warnSpy = undefined;
      noteSpy?.mockRestore();
      noteSpy = undefined;
    });

    /** Spy on the order-notice log for one test. */
    const spyOnNotices = () => {
      const spy = jest.spyOn(
        ConversionIngestService.prototype as unknown as {
          noteInvolveNotice: (input: unknown) => void;
        },
        'noteInvolveNotice',
      );
      noteSpy = spy;
      return spy;
    };

    /** The `postback_on_approved_order` lines this ingest logged. */
    const approvedOrderLines = () =>
      (warnSpy?.mock.calls ?? [])
        .map((call) => String((call as unknown[])[0]))
        .filter((line) => line.startsWith('postback_on_approved_order '));

    /** No lifecycle write, no direct write, no partner word or time. */
    const expectNothingWritten = () => {
      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    };

    it.each<[string, Record<string, string>]>([
      ['a new payout and sale amount', { payout: '9', sale_amount: '180' }],
      ['a new currency', { currency: 'USD' }],
      ['the same amounts (a plain re-send)', {}],
    ])(
      'given an approved notice with %s for an order stored as approved > then nothing is written',
      async (_label, over) => {
        existingRow = { conversion_status: 'approved' };

        await expect(
          involvePostback({ status: 'approved', ...over }),
        ).resolves.toBe('skipped');
        expectNothingWritten();
      },
    );

    it.each<[string, string]>([
      ['legacy paid', 'paid'],
      ['approved with padding and capitals', ' Approved '],
    ])(
      'given an approved notice for an order stored as %s > then nothing is written, so the stored status stays',
      async (_label, storedStatus) => {
        existingRow = { conversion_status: storedStatus };

        await expect(involvePostback({ status: 'approved' })).resolves.toBe(
          'skipped',
        );
        expectNothingWritten();
      },
    );

    it('given an approved notice for an approved order with no locked cashback (payout 0, cashback lock on) > then nothing is written, so the postback does not lock it', async () => {
      process.env[LOCK] = '1';
      existingRow = { conversion_status: 'approved', payout: 0 };

      await expect(
        involvePostback({ status: 'approved', payout: '9' }),
      ).resolves.toBe('skipped');
      expectNothingWritten();
    });

    it('given a refused postback > then the notice log records it as dropped, postback_on_approved_order', async () => {
      const spy = spyOnNotices();
      existingRow = { conversion_status: 'approved' };

      await expect(
        involvePostback({ status: 'approved', payout: '9' }),
      ).resolves.toBe('skipped');
      expect(spy.mock.calls).toEqual([
        [
          {
            outcome: 'dropped',
            reason: 'postback_on_approved_order',
            conversion_id: 9101,
            offer_id: 10,
          },
        ],
      ]);
    });

    it('given a refused postback > then it logs one postback_on_approved_order line, with no amount', async () => {
      existingRow = { conversion_status: 'approved' };

      await expect(
        involvePostback({ status: 'approved', payout: '9' }),
      ).resolves.toBe('skipped');
      expect(approvedOrderLines()).toEqual([
        'postback_on_approved_order source=involve conversion_id=9101',
      ]);
    });

    it.each(['FALSE', 'False', '0', 'off', ''])(
      'given the brake set to %p > then an approved order still keeps its amounts',
      async (value) => {
        process.env[BRAKE] = value;
        existingRow = { conversion_status: 'approved' };

        await expect(
          involvePostback({ status: 'approved', payout: '9' }),
        ).resolves.toBe('skipped');
        expectNothingWritten();
      },
    );

    it('given the brake set to false > then an approved notice rewrites an order stored as approved, as before', async () => {
      process.env[BRAKE] = 'false';
      existingRow = { conversion_status: 'approved' };

      await expect(
        involvePostback({ status: 'approved', payout: '9' }),
      ).resolves.toBe('upserted');
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted()).toMatchObject({
        conversion_status: 'approved',
        payout: 9,
      });
      expect(approvedOrderLines()).toEqual([]);
    });

    it('given a rejection for an order stored as approved > then it is written, so a partner reversal still lands (decision B)', async () => {
      existingRow = { conversion_status: 'approved' };

      await expect(involvePostback({ status: 'rejected' })).resolves.toBe(
        'upserted',
      );
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('rejected');
    });

    it('given a pending notice for an order stored as approved > then it goes on to the lifecycle, whose forward-only guard refuses it', async () => {
      const spy = spyOnNotices();
      existingRow = { conversion_status: 'approved' };

      await involvePostback({ status: 'pending' });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('pending');
      expect(
        spy.mock.calls.map(([note]) => (note as { reason?: string }).reason),
      ).not.toContain('postback_on_approved_order');
    });

    it("given Involve's paid word for an order stored as approved > then it is noted as postback_awaits_pull, since only the pull records paid", async () => {
      const spy = spyOnNotices();
      existingRow = { conversion_status: 'approved' };

      await expect(involvePostback({ status: 'paid' })).resolves.toBe(
        'skipped',
      );
      expect(spy.mock.calls).toEqual([
        [
          {
            outcome: 'dropped',
            reason: 'postback_awaits_pull',
            conversion_id: 9101,
            offer_id: 10,
          },
        ],
      ]);
      expect(approvedOrderLines()).toEqual([]);
    });

    it('given an approval an earlier guard holds (dated before the tracking link) for an order stored as approved > then the hold goes on to the lifecycle', async () => {
      existingRow = { conversion_status: 'approved' };
      firstMintAt = new Date(Date.now() - 10 * DAY_MS);

      await involvePostback({
        status: 'approved',
        datetime_conversion: involveStamp(new Date(Date.now() - 40 * DAY_MS)),
      });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(PREDATES_MINT_REASON);
    });

    it('given a first-seen approval > then it is stored held, not judged by this guard', async () => {
      await involvePostback({ status: 'approved' });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted().conversion_status).toBe('quarantined');
      expect(persisted().flag_reason).toBe(UNCONFIRMED_FIRST_APPROVAL_REASON);
      expect(approvedOrderLines()).toEqual([]);
    });

    it('given an Optimise postback with a new payout for an order stored as approved > then it is written as before (this guard is Involve only)', async () => {
      existingRow = { conversion_id: 5151, conversion_status: 'approved' };

      await networkPostback('optimise', {
        conversion_status: 'approved',
        payout: 9,
      });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(persisted()).toMatchObject({
        conversion_status: 'approved',
        payout: 9,
      });
    });
  });

  describe('#3107 D3-B: a notice the take-back line refused is noted as dropped, not saved (review r2 LOW 4)', () => {
    /** An approved order whose take-back line is open. No line store is wired here: the refusal needs none. */
    const takenBack = (over: Record<string, unknown> = {}) => ({
      _id: '64b000000000000000009101',
      conversion_status: 'approved',
      aff_sub1: `user_id:${HEX24}`,
      partner_reversal_open_at: new Date('2026-10-29T00:00:00.000Z'),
      partner_reversal_count: 1,
      ...over,
    });
    let noteSpy: { mockRestore: () => void } | undefined;
    afterEach(() => {
      noteSpy?.mockRestore();
      noteSpy = undefined;
    });

    it('given an Involve rejection of an order whose take-back is open > then nothing is written and the notice log says dropped, partner_reversal_refused', async () => {
      const spy = jest.spyOn(
        ConversionIngestService.prototype as unknown as {
          noteInvolveNotice: (input: unknown) => void;
        },
        'noteInvolveNotice',
      );
      noteSpy = spy;
      existingRow = takenBack();

      await expect(involvePostback({ status: 'rejected' })).resolves.toBe(
        'upserted',
      );

      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(spy.mock.calls).toEqual([
        [
          {
            outcome: 'dropped',
            reason: 'partner_reversal_refused',
            conversion_id: 9101,
            offer_id: 10,
          },
        ],
      ]);
    });

    it('given an AccessTrade rejection of an order whose take-back is open > then nothing is written and the notice log says dropped, partner_reversal_refused', async () => {
      const spy = jest.spyOn(
        ConversionIngestService.prototype as unknown as {
          notePartnerNotice: (partner: unknown, input: unknown) => void;
        },
        'notePartnerNotice',
      );
      noteSpy = spy;
      existingRow = takenBack({ source: 'accesstrade' });

      await networkPostback('accesstrade', { conversion_status: 'rejected' });

      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(spy.mock.calls).toEqual([
        [
          'accesstrade',
          {
            outcome: 'dropped',
            reason: 'partner_reversal_refused',
            conversion_id: 'accesstrade-1',
            offer_id: 10,
          },
        ],
      ]);
    });

    it('given an Involve postback the lifecycle refuses as a backwards move > then the notice log still says saved, not partner_reversal_refused', async () => {
      const spy = jest.spyOn(
        ConversionIngestService.prototype as unknown as {
          noteInvolveNotice: (input: unknown) => void;
        },
        'noteInvolveNotice',
      );
      noteSpy = spy;
      existingRow = { conversion_status: 'pending' };
      lifecycle.ingest.mockResolvedValueOnce({
        outcome: 'ignored_regression',
        transition_version: 1,
      });

      await expect(involvePostback({ status: 'pending' })).resolves.toBe(
        'upserted',
      );

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls).toEqual([
        [
          {
            outcome: 'saved',
            reason: 'pending',
            conversion_id: 9101,
            offer_id: 10,
            conversion_status: 'pending',
          },
        ],
      ]);
    });

    it('given an AccessTrade postback the lifecycle refuses as a backwards move > then the notice log still says saved, not partner_reversal_refused', async () => {
      const spy = jest.spyOn(
        ConversionIngestService.prototype as unknown as {
          notePartnerNotice: (partner: unknown, input: unknown) => void;
        },
        'notePartnerNotice',
      );
      noteSpy = spy;
      existingRow = { conversion_status: 'pending', source: 'accesstrade' };
      lifecycle.ingest.mockResolvedValueOnce({
        outcome: 'ignored_regression',
        transition_version: 1,
      });

      await networkPostback('accesstrade', { conversion_status: 'pending' });

      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls).toEqual([
        [
          'accesstrade',
          {
            outcome: 'saved',
            reason: 'pending',
            conversion_id: 'accesstrade-1',
            offer_id: 10,
            conversion_status: 'pending',
          },
        ],
      ]);
    });
  });
});
