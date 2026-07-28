import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConversionIngestService } from './conversion-ingest.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { NotificationService } from 'src/notification/notification.service';
import { Types } from 'mongoose';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';

describe('ConversionIngestService', () => {
  let service: ConversionIngestService;
  let conversionModel: {
    findOneAndUpdate: jest.Mock;
  };
  let offerModel: {
    findOne: jest.Mock;
  };
  let deeplinkModel: {
    exists: jest.Mock;
  };
  let analytics: { capture: jest.Mock };
  let notifications: { dispatch: jest.Mock };

  const HEX24 = '68bf99fed9667685c1637607';

  beforeEach(async () => {
    conversionModel = {
      findOneAndUpdate: jest.fn().mockResolvedValue({}),
    };
    offerModel = {
      findOne: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
        }),
      }),
    };
    // Existing tests in this describe predate the attribution-quarantine
    // check; a truthy `exists()` preserves their "matched mint" expectations
    // unchanged (see postback-attribution.spec.ts + the dedicated
    // `attribution` describe below for the unmatched-mint paths).
    deeplinkModel = {
      exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    };
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        ConversionIngestService,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
        { provide: AnalyticsService, useValue: analytics },
        { provide: NotificationService, useValue: notifications },
      ],
    }).compile();

    service = moduleRef.get(ConversionIngestService);
  });

  describe('conversion_recorded analytics (PDPA-safe)', () => {
    const postback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9001',
      offer_id: '100',
      offer_name: 'Test Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '3',
      sale_amount_local: '50',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
      ...overrides,
    });

    it('captures conversion_recorded with source/status/offer/amount_band/has_user on a new postback', async () => {
      await service.upsertFromPostback(postback());

      expect(analytics.capture).toHaveBeenCalledWith(
        'conversion_recorded',
        expect.objectContaining({ userId: HEX24 }),
        expect.objectContaining({
          source: 'involve',
          status: 'pending',
          offer_id: 100,
          amount_band: '0-100',
          has_user: true,
        }),
      );
    });

    it('emits conversion_orphaned under the system distinct id when aff_sub is unresolvable', async () => {
      await service.upsertFromPostback(postback({ aff_sub: 'no-user-here' }));

      expect(analytics.capture).toHaveBeenCalledWith(
        'conversion_orphaned',
        expect.objectContaining({ requestDistinctId: 'system' }),
        expect.objectContaining({
          network: 'involve',
          reason: 'unattributed_manual_link',
        }),
      );
      expect(analytics.capture).not.toHaveBeenCalledWith(
        'conversion_recorded',
        expect.anything(),
        expect.anything(),
      );
    });

    it('does NOT capture when the payload is skipped (non-numeric conversion_id)', async () => {
      const result = await service.upsertFromPostback(
        postback({ conversion_id: 'not-a-number' }),
      );

      expect(result).toBe('skipped');
      expect(analytics.capture).not.toHaveBeenCalled();
    });

    it('captures conversion_recorded on authoritative-pull when lifecycle applies', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
      };
      const pullService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await pullService.upsertConversion({
        conversion_id: 9100,
        conversion_status: 'pending',
        offer_id: 100,
        payout: 42,
        aff_sub1: `user_id:${HEX24}`,
        source: 'involve',
      });

      expect(lifecycle.ingest).toHaveBeenCalled();
      expect(analytics.capture).toHaveBeenCalledWith(
        'conversion_recorded',
        expect.objectContaining({ userId: HEX24 }),
        expect.objectContaining({
          source: 'involve',
          status: 'pending',
          offer_id: 100,
          amount_band: '0-100',
          has_user: true,
        }),
      );
    });

    it('does NOT capture conversion_recorded on authoritative-pull duplicate', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'duplicate' }),
      };
      const pullService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await pullService.upsertConversion({
        conversion_id: 9101,
        conversion_status: 'pending',
        offer_id: 100,
        payout: 42,
        aff_sub1: `user_id:${HEX24}`,
      });

      expect(analytics.capture).not.toHaveBeenCalled();
    });

    it('never puts raw aff_sub or sale/payout amounts in the event properties', async () => {
      await service.upsertFromPostback(postback());

      const props = analytics.capture.mock.calls[0]?.[2] ?? {};
      expect(props).not.toHaveProperty('aff_sub');
      expect(props).not.toHaveProperty('payout');
      expect(props).not.toHaveProperty('sale_amount');
    });
  });

  it('upsertFromPostback > given valid token payload > then upserts conversion with merchant_id from offer', async () => {
    const result = await service.upsertFromPostback({
      conversion_id: '9001',
      offer_id: '100',
      offer_name: 'Test Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '3',
      sale_amount_local: '50',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
    });

    expect(result).toBe('upserted');
    expect(offerModel.findOne).toHaveBeenCalledWith({
      offer_id: 100,
      source: 'involve',
    });
    expect(conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
      { conversion_id: 9001 },
      expect.objectContaining({
        conversion_id: 9001,
        merchant_id: 77,
        aff_sub1: `user_id:${HEX24}`,
        user_id: new Types.ObjectId(HEX24),
      }),
      { upsert: true, new: true },
    );
  });

  it('upsertFromPostback > given same conversion_id twice > then upserts twice (idempotent key)', async () => {
    await service.upsertFromPostback({
      conversion_id: '1',
      offer_id: '2',
      offer_name: 'Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      status: 'pending',
      aff_sub: `user_id:${HEX24}`,
    });
    await service.upsertFromPostback({
      conversion_id: '1',
      offer_id: '2',
      offer_name: 'Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      status: 'approved',
      aff_sub: `user_id:${HEX24}`,
    });

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(conversionModel.findOneAndUpdate.mock.calls[1][1]).toMatchObject({
      conversion_status: 'approved',
    });
  });

  it('upsertFromPostback > given missing conversion_id > then skips upsert', async () => {
    const result = await service.upsertFromPostback({ offer_id: '1' });

    expect(result).toBe('skipped');
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  describe('upsertFromPostback > attribution', () => {
    const USER_HEX = '68bf99fed9667685c1637607';

    function buildService(deeplinkExists: boolean) {
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn(() =>
          Promise.resolve(deeplinkExists ? { _id: 'dl1' } : null),
        ),
      };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        undefined,
        undefined,
      );
      return { service, captured, deeplinkModel };
    }

    const query = {
      conversion_id: '999',
      offer_id: '1',
      status: 'paid',
      aff_sub: `user_id:${USER_HEX}`,
      payout: '5000',
      sale_amount: '5000',
    };

    it('given a postback whose user+offer has an issued mint > stays approved', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given a forged postback with no issued mint > is quarantined', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    it('given a postback with no parsable aff_sub > is quarantined without a mint lookup', async () => {
      const { service, captured, deeplinkModel } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: 'garbage' });
      expect(deeplinkModel.exists).not.toHaveBeenCalled();
      expect(captured[0].conversion_status).toBe('quarantined');
    });

    it('given no parsable aff_sub (hand-pasted link) > uses the unattributed reason', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: '' });
      expect(captured[0].flag_reason).toBe('unattributed_manual_link');
    });

    it('given a logged-out guest click > uses the guest reason, not the hand-pasted-link reason', async () => {
      // The app buckets logged-out Xtra clicks as aff_sub=user_id:guest
      // (appendUserAffSub, #711 REQ-OPEN-3). "guest" is not 24 hex, so it does
      // not parse to a user and lands in the same no-parsable-user branch as an
      // admin-pasted partner link. Those are different ops follow-ups — chase a
      // brand's missing mintable link vs. accept that anonymous traffic
      // converts — and guest volume is the larger of the two, so sharing one
      // label would bury the brand-config signal it exists to surface.
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: 'user_id:guest' });
      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unattributed_guest_click');
    });

    it('given a parsable user with no mint (forgery) > uses the mismatch reason', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    it('given a forged postback > the quarantined row cannot match the approved balance filter', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).not.toBe('approved');
    });

    it('given a legacy mint row with no `source` field > still counts as an issued mint and stays approved', async () => {
      // Deeplink rows minted before the `source` field existed (commit
      // c6524b0d, 2026-07-13) have no `source` key at all — not `source: null`,
      // simply absent. `findOne({ source: 'involve' })` never matches a
      // missing key, so a naive equality predicate would quarantine every
      // legacy-minted conversion as an unmatched/forged claim.
      const legacyDeeplink = {
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 1,
      };
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn((filter: Record<string, unknown>) =>
          Promise.resolve(
            matchesMongoFilter(filter, legacyDeeplink)
              ? { _id: 'legacy-dl' }
              : null,
          ),
        ),
      };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        undefined,
        undefined,
      );

      await service.upsertFromPostback(query);

      expect(deeplinkModel.exists).toHaveBeenCalled();
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given an Xtra click-registration row instead of a mint > counts as attributable and stays approved', async () => {
      // Involve Xtra "Shop Now" deliberately never mints (#711 REQ-ATTR-1 — the
      // /deeplink/generate cap), so there is no `source: 'involve'` deeplink to
      // find. `POST /involve/xtra-click` records the click under its own source
      // instead, and that row is what makes a legitimate Xtra purchase
      // attributable rather than quarantined as a forgery.
      const xtraClickRow = {
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 1,
        source: XTRA_CLICK_SOURCE,
      };
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn((filter: Record<string, unknown>) =>
          Promise.resolve(
            matchesMongoFilter(filter, xtraClickRow)
              ? { _id: 'xtra-click' }
              : null,
          ),
        ),
      };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        undefined,
        undefined,
        undefined,
      );

      await service.upsertFromPostback(query);

      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given a forged postback routed through the lifecycle service (production path) > the projected status is still quarantined', async () => {
      const lifecycleCaptured: Record<string, unknown>[] = [];
      const lifecycleStub = {
        ingest: jest.fn((doc: Record<string, unknown>) => {
          lifecycleCaptured.push(doc);
          return Promise.resolve({ outcome: 'applied' });
        }),
      };
      const conversionModel = { findOneAndUpdate: jest.fn() };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = { exists: jest.fn(() => Promise.resolve(null)) };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        lifecycleStub as never,
        undefined,
      );

      await service.upsertFromPostback(query);

      // InvolveModule imports QuestTaskEngineModule, which provides
      // QuestConversionLifecycleService — so in production the @Optional()
      // lifecycleService IS injected, and upsertConversion routes through
      // `this.lifecycleService.ingest(...)` instead of
      // `conversionModel.findOneAndUpdate`. This test exercises that branch
      // directly so the quarantine guarantee is pinned on the writer
      // production actually uses, not only on the DI-less fallback.
      expect(lifecycleStub.ingest).toHaveBeenCalled();
      expect(lifecycleCaptured[0].conversion_status).toBe('quarantined');
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a postback that is BOTH out-of-range AND unmatched > quarantine wins but the amount-range signal survives in raw', async () => {
      // Seam between Task 2 (amount bounds-checking in the mapper) and Task 1
      // (attribution quarantine): the mapper already stamps
      // flag_reason: 'amount_out_of_range' before this guard ever runs, since
      // payout magnitude here (99999999999) exceeds MAX_CONVERSION_AMOUNT.
      // The row must still land quarantined (unmatched_attribution is the
      // primary, balance-relevant reason), but the out-of-range diagnostic
      // must not be silently lost for ops review.
      const { service, captured } = buildService(false);
      await service.upsertFromPostback({ ...query, payout: '99999999999' });

      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
      expect(
        (captured[0].raw as Record<string, unknown>).original_flag_reason,
      ).toBe('amount_out_of_range');
    });

    it('given a matched mint with an out-of-range payout > still quarantines (soft flag alone is not balance-safe)', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, payout: '99999999999' });

      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('amount_out_of_range');
      expect(captured[0].conversion_status).not.toBe('approved');
    });

    it('given a matched mint with offer_name=reward_conversion_quest > quarantines forged quest reward naming', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({
        ...query,
        offer_name: 'reward_conversion_quest',
      });

      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('forged_quest_reward_name');
    });
  });

  // ---------------------------------------------------------------------------
  // Phase D — per-click aff_sub2 → activation event linkage.
  //
  // GototrackService pre-generates an ObjectId per activation, appends it to the
  // click URL as `aff_sub2`, and stores the decorated link on the activation row.
  // Involve echoes `aff_sub2` back on the conversion postback. On ingest we
  // resolve that id back to the activation event so the conversion carries an
  // auditable `attribution_source: 'gototrack'` + activation_event_id — and if
  // the activation's user does NOT match the aff_sub1 user, we flag the row
  // (mismatch is a forgery/replay signal, not a credit).
  // ---------------------------------------------------------------------------
  describe('upsertConversion > gototrack aff_sub2 attribution linkage', () => {
    const USER_HEX = '68bf99fed9667685c1637607';
    const OTHER_USER_HEX = '68bf99fed9667685c1637608';
    const ACTIVATION_HEX = '507f1f77bcf86cd799439014';

    type ActivationRow = {
      _id: Types.ObjectId;
      user_id: string;
      merchant_id: string;
    } | null;

    function buildServiceWithActivations(
      lookup: (id: string) => ActivationRow,
    ) {
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn(() => Promise.resolve({ _id: 'dl1' })),
      };
      const activationEventModel = {
        findOne: jest.fn((filter: { _id?: unknown }) => ({
          lean: () =>
            Promise.resolve(
              lookup(
                String(
                  (filter?._id as Types.ObjectId)?.toString?.() ?? filter?._id,
                ),
              ),
            ),
        })),
      };
      // Positional args must line up with the ConversionIngestService
      // constructor. The activation lookup is threaded in as an additional
      // @Optional() dependency after the notification service.
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        undefined,
        undefined,
        undefined,
        activationEventModel as never,
      );
      return { service, captured, activationEventModel };
    }

    const postback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9200',
      offer_id: '1',
      status: 'paid',
      aff_sub: `user_id:${USER_HEX}`,
      aff_sub2: ACTIVATION_HEX,
      payout: '50',
      sale_amount: '500',
      ...overrides,
    });

    it('upsertConversion > given aff_sub2 resolving to an activation for the same user > then attribution_source is gototrack', async () => {
      const { service, captured, activationEventModel } =
        buildServiceWithActivations((id) =>
          id === ACTIVATION_HEX
            ? {
                _id: new Types.ObjectId(ACTIVATION_HEX),
                user_id: USER_HEX,
                merchant_id: 'shopee-th',
              }
            : null,
        );

      await service.upsertFromPostback(postback());

      // The row must NOT be flagged — same user across aff_sub1 and the
      // activation binding is exactly the receipt Phase D was built to give.
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
      expect(captured[0].attribution_source).toBe('gototrack');
      expect(String(captured[0].activation_event_id)).toBe(ACTIVATION_HEX);
      expect(activationEventModel.findOne).toHaveBeenCalled();
    });

    it('upsertConversion > given aff_sub2 belonging to a different user > then it flags rather than credits', async () => {
      // Attacker replays another user's aff_sub2 on their own click. The row
      // must land quarantined — never approved — because the activation
      // record binds a DIFFERENT user than the one aff_sub1 claims.
      const { service, captured } = buildServiceWithActivations((id) =>
        id === ACTIVATION_HEX
          ? {
              _id: new Types.ObjectId(ACTIVATION_HEX),
              user_id: OTHER_USER_HEX,
              merchant_id: 'shopee-th',
            }
          : null,
      );

      await service.upsertFromPostback(postback());

      expect(captured[0].conversion_status).not.toBe('approved');
      expect(captured[0].flagged).toBe(true);
      // Distinct flag reason so ops can triage a replay/forgery apart from
      // ordinary unattributed traffic.
      expect(captured[0].flag_reason).toBe('activation_user_mismatch');
      // The mismatched activation id survives in raw so ops can reconstruct
      // which record was replayed against which user.
      expect((captured[0].raw as Record<string, unknown>).aff_sub2).toBe(
        ACTIVATION_HEX,
      );
    });

    it('upsertConversion > given aff_sub2 that is not a valid ObjectId > then leaves attribution_source unset (no lookup)', async () => {
      // Only 24-hex candidates are activation-event ids. Any other shape is
      // either legacy traffic or a garbage claim, and must not spend a Mongo
      // lookup on every postback.
      const { service, captured, activationEventModel } =
        buildServiceWithActivations(() => null);

      await service.upsertFromPostback(postback({ aff_sub2: 'not-hex' }));

      expect(activationEventModel.findOne).not.toHaveBeenCalled();
      expect(captured[0].attribution_source).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
    });

    it('upsertConversion > given aff_sub2 with no matching activation > then leaves attribution_source unset (row still credits on aff_sub1)', async () => {
      // A conversion with an unresolved aff_sub2 still deserves credit if
      // aff_sub1 (the user identity) matches an issued mint. The absence of
      // the activation record is diagnostic, not disqualifying.
      const { service, captured } = buildServiceWithActivations(() => null);

      await service.upsertFromPostback(postback());

      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].attribution_source).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // cashback.tracked notification.
  //
  // Deliberately wired to the POSTBACK path only, never to upsertConversion.
  // The postback is the live "we just saw your purchase" moment; upsertConversion
  // is also the authoritative-pull/cron reconciliation path, and a backfill pass
  // over historical pending rows there would email thousands of members at once
  // about purchases they made months ago.
  // ---------------------------------------------------------------------------
  describe('cashback.tracked notification', () => {
    const trackedPostback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9100',
      offer_id: '100',
      offer_name: 'Shopee',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '42.5',
      sale_amount_local: '500',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
      ...overrides,
    });

    it('given a pending postback for a known user > then dispatches cashback.tracked keyed on the conversion id', async () => {
      await service.upsertFromPostback(trackedPostback());

      expect(notifications.dispatch).toHaveBeenCalledWith({
        userId: HEX24,
        event: 'cashback.tracked',
        occurrenceId: 'involve:conversion:9100',
        vars: {
          amount: '42.50',
          currency: 'THB',
          merchant: 'Shopee',
          reference: '9100',
        },
      });
    });

    it('given an already-approved postback > then no tracked notification is dispatched', async () => {
      // cashback.confirmed owns the approved transition. Sending "we tracked it,
      // it becomes withdrawable once the store confirms" for a row that is
      // ALREADY confirmed would be a lie about the state of the member's money.
      await service.upsertFromPostback(
        trackedPostback({ status: 'approved', conversion_id: '9101' }),
      );

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a pending postback with no resolvable user > then no notification is dispatched', async () => {
      await service.upsertFromPostback(
        trackedPostback({ aff_sub: 'not-a-user-ref', conversion_id: '9102' }),
      );

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the notification transport throws > then the postback is still accepted', async () => {
      // Blast radius: Involve retries a non-2xx postback. A mail outage must not
      // make us re-ingest the same conversion on a retry loop.
      notifications.dispatch.mockRejectedValue(new Error('mail exploded'));

      await expect(
        service.upsertFromPostback(trackedPostback({ conversion_id: '9103' })),
      ).resolves.toBe('upserted');
      expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('given a pending postback whose user+offer has NO issued mint > then no notification is dispatched', async () => {
      // Merge seam between the attribution quarantine and this notification.
      // A postback carries an attacker-controlled aff_sub, so anyone holding a
      // leaked postback token could otherwise mail an arbitrary member a fake
      // "we tracked your purchase" for a purchase that never happened. The
      // quarantine rewrites conversion_status to 'quarantined', which must fail
      // the `pending` gate — so upsertFromPostback has to hand
      // notifyCashbackTracked the GUARDED payload, not the raw mapped one.
      deeplinkModel.exists.mockResolvedValue(null);

      await expect(
        service.upsertFromPostback(trackedPostback({ conversion_id: '9104' })),
      ).resolves.toBe('upserted');

      expect(notifications.dispatch).not.toHaveBeenCalled();
      // The row still persists for ops review — quarantine, not silent drop.
      expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    });
  });
});
