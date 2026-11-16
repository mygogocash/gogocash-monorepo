import { Types } from 'mongoose';

import { accountLinkObjectId } from './account-link-identity';
import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { MongoPdpaConsentAdapter } from './pdpa-consent.mongo.adapter';
import { PdpaConsentService } from './pdpa-consent.service';
import type { RecordConsentDto } from './dto/record-consent.dto';

// prod-readiness F13: consent must be persisted server-side (the app banner
// previously POSTed to a non-existent route and swallowed the 404).
describe('PdpaConsentService.recordConsent', () => {
  const dto: RecordConsentDto = {
    consentId: 'install-abc',
    method: 'IN_APP_ONBOARDING',
    purposes: [
      { purposeCode: 'CASHBACK_TRACKING', granted: true, consentText: 'x' },
      { purposeCode: 'ANALYTICS_TRACKING', granted: false, consentText: 'y' },
    ],
    locale: 'en',
    policyVersion: 1,
  };

  const build = (analytics?: { capture: jest.Mock }) => {
    const created = { _id: new Types.ObjectId() };
    const exec = jest.fn();
    const lean = jest.fn(() => ({ exec }));
    const sort = jest.fn(() => ({ lean }));
    const consentModel = {
      create: jest.fn().mockResolvedValue(created),
      findOne: jest.fn(() => ({ sort })),
      // The ACCOUNT_LINK upsert recordConsent performs for authenticated
      // decisions (via linkConsentToUser).
      findOneAndUpdate: jest
        .fn()
        .mockResolvedValue({ _id: new Types.ObjectId() }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const decisionCache = {
      getOrCompute: jest.fn(
        async (
          _key: unknown,
          compute: () => Promise<boolean>,
        ): Promise<boolean> => compute(),
      ),
      invalidate: jest.fn(),
    };
    const service = new PdpaConsentService(
      new MongoPdpaConsentAdapter(consentModel as never),
      decisionCache as unknown as ConsentDecisionCacheService,
      analytics as never,
    );
    return { service, consentModel, created, exec, sort, decisionCache };
  };

  it('persists an anonymous consent record keyed by consentId', async () => {
    const { service, consentModel, created, decisionCache } = build();

    const result = await service.recordConsent(dto);

    expect(consentModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        consentId: 'install-abc',
        method: 'IN_APP_ONBOARDING',
        purposes: dto.purposes,
        locale: 'en',
        userId: undefined,
        // #2230 — the notice version in force when the person decided. Without
        // it the row cannot say WHICH policy was agreed to, only its wording.
        policyVersion: 1,
      }),
    );
    expect(decisionCache.invalidate).toHaveBeenCalledWith({
      consentId: 'install-abc',
      userId: undefined,
    });
    expect(result).toEqual({ recorded: true, id: created._id.toString() });
  });

  it('omits policyVersion rather than inventing one when an old client does not send it', async () => {
    const { service, consentModel } = build();
    const legacyDto = { ...dto };
    delete (legacyDto as { policyVersion?: number }).policyVersion;

    await service.recordConsent(legacyDto);

    // Legacy rows are version-unknown by design (#2230): a backfilled or
    // defaulted version would claim evidence that does not exist.
    expect(consentModel.create.mock.calls[0][0].policyVersion).toBeUndefined();
  });

  it('stores legacy purposeCode strings verbatim (never rewrites append-only rows)', async () => {
    const { service, consentModel } = build();

    await service.recordConsent(dto);

    expect(consentModel.create.mock.calls[0][0].purposes).toEqual([
      { purposeCode: 'CASHBACK_TRACKING', granted: true, consentText: 'x' },
      { purposeCode: 'ANALYTICS_TRACKING', granted: false, consentText: 'y' },
    ]);
  });

  it('links a userId when a valid one is supplied', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();

    await service.recordConsent(dto, userId);

    const arg = consentModel.create.mock.calls[0][0];
    expect(arg.userId).toBeInstanceOf(Types.ObjectId);
    expect(String(arg.userId)).toBe(userId);
  });

  it('ignores an invalid userId (records anonymously)', async () => {
    const { service, consentModel } = build();

    await service.recordConsent(dto, 'not-an-objectid');

    expect(consentModel.create.mock.calls[0][0].userId).toBeUndefined();
  });

  /*
   * #1496 root cause. `recordConsent` is the one moment the server certainly
   * holds (consentId, userId) together, and it used to discard the association:
   * the decision row got a userId, but no ACCOUNT_LINK row was written. The
   * login-time link (auth.controller) and the client bridge are compensations
   * that only fire on a later exchange — a member whose only authenticated
   * touch is a Privacy Centre change never got a link, so a NEWER anonymous
   * revocation on the same install stayed invisible to userId-only callers and
   * latest-decision-wins silently inverted.
   */
  describe('links the install to the account when both keys are present', () => {
    it('upserts the ACCOUNT_LINK identity alongside an authenticated decision', async () => {
      const { service, consentModel } = build();
      const userId = new Types.ObjectId().toHexString();

      await service.recordConsent(dto, userId);

      expect(consentModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [identity, update, options] =
        consentModel.findOneAndUpdate.mock.calls[0];
      expect(identity).toEqual({
        consentId: 'install-abc',
        userId: expect.any(Types.ObjectId),
        method: 'ACCOUNT_LINK',
      });
      expect(String(identity.userId)).toBe(userId);
      // Identity plumbing only — the link must never be able to grant anything.
      expect(update.$setOnInsert.purposes).toEqual([
        { purposeCode: 'ACCOUNT_LINK', granted: true },
      ]);
      expect(options).toMatchObject({ upsert: true });
    });

    it('writes no link for an anonymous decision', async () => {
      const { service, consentModel } = build();

      await service.recordConsent(dto);

      expect(consentModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('writes no link for an invalid userId', async () => {
      const { service, consentModel } = build();

      await service.recordConsent(dto, 'not-an-objectid');

      expect(consentModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('still records the decision when the link write fails', async () => {
      // Same contract as the login-time link: identity plumbing must never
      // block or roll back the consent decision itself.
      const { service, consentModel, created } = build();
      consentModel.findOneAndUpdate.mockRejectedValueOnce(
        new Error('mongo unavailable'),
      );
      const userId = new Types.ObjectId().toHexString();

      await expect(service.recordConsent(dto, userId)).resolves.toEqual({
        recorded: true,
        id: created._id.toString(),
      });
    });

    /*
     * `method` is a free client string, and ACCOUNT_LINK rows are read back by
     * `findLinkedConsentIds` as identity. Without this rejection an
     * authenticated client could POST method: 'ACCOUNT_LINK' with an arbitrary
     * consentId and register any install as its own — forging through
     * `recordConsent` the very row only `linkConsentToUser` may write.
     */
    it('rejects a client-supplied ACCOUNT_LINK method instead of recording it', async () => {
      const { service, consentModel } = build();
      const userId = new Types.ObjectId().toHexString();

      await expect(
        service.recordConsent({ ...dto, method: 'ACCOUNT_LINK' }, userId),
      ).rejects.toMatchObject({ status: 400 });

      expect(consentModel.create).not.toHaveBeenCalled();
      expect(consentModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  it('recordConsent > given deny-ish IN_APP_ONBOARDING dto > then emits banner_shown + consent_denied after commit', async () => {
    const analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    const { service, consentModel } = build(analytics);

    await service.recordConsent(dto);

    expect(consentModel.create).toHaveBeenCalled();
    expect(analytics.capture).toHaveBeenCalledWith(
      'consent_banner_shown',
      expect.objectContaining({
        distinctId: 'install-abc',
        anonymousId: 'install-abc',
        platform: 'api',
      }),
      { platform: 'api' },
    );
    expect(analytics.capture).toHaveBeenCalledWith(
      'consent_denied',
      expect.objectContaining({
        distinctId: 'install-abc',
        anonymousId: 'install-abc',
        platform: 'api',
      }),
      {
        purposes_denied: ['product_analytics'],
        method: 'IN_APP_ONBOARDING',
      },
    );
  });

  it('returns true when the latest install record grants the canonical purpose', async () => {
    const { service, consentModel, exec, sort } = build();
    exec.mockResolvedValue({
      purposes: [
        { purposeCode: 'MARKETING_ANALYTICS', granted: true },
        { purposeCode: 'ANALYTICS_TRACKING', granted: true },
      ],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'marketing_analytics',
      }),
    ).resolves.toBe(true);

    expect(consentModel.findOne).toHaveBeenCalledWith(
      {
        consentId: 'install-abc',
        'purposes.purposeCode': {
          $in: ['marketing_analytics', 'MARKETING_ANALYTICS'],
        },
      },
      { purposes: 1 },
    );
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  it('matches legacy ANALYTICS_TRACKING when asked for product_analytics', async () => {
    const { service, exec } = build();
    exec.mockResolvedValue({
      purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'product_analytics',
      }),
    ).resolves.toBe(true);
  });

  it('matches legacy CASHBACK_TRACKING when asked for essential', async () => {
    const { service, exec } = build();
    exec.mockResolvedValue({
      purposes: [{ purposeCode: 'CASHBACK_TRACKING', granted: true }],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'essential',
      }),
    ).resolves.toBe(true);
  });

  it('returns false when the purpose is absent or denied', async () => {
    const { service, exec } = build();
    exec.mockResolvedValue({
      purposes: [{ purposeCode: 'MARKETING_ANALYTICS', granted: false }],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'marketing_analytics',
      }),
    ).resolves.toBe(false);
  });

  it('returns false for an unknown purpose code', async () => {
    const { service, consentModel } = build();

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'TRACKING_EVERYTHING',
      }),
    ).resolves.toBe(false);

    expect(consentModel.findOne).not.toHaveBeenCalled();
  });

  it('falls back to a valid user id when no install record exists', async () => {
    const { service, consentModel, exec } = build();
    const userId = new Types.ObjectId().toHexString();
    exec.mockResolvedValueOnce(null).mockResolvedValueOnce({
      purposes: [{ purposeCode: 'MARKETING_ANALYTICS', granted: true }],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'unknown-install',
        purposeCode: 'marketing_analytics',
        userId,
      }),
    ).resolves.toBe(true);

    expect(consentModel.findOne).toHaveBeenCalledTimes(2);
    expect(consentModel.findOne).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        'purposes.purposeCode': {
          $in: ['marketing_analytics', 'MARKETING_ANALYTICS'],
        },
        userId: expect.any(Types.ObjectId),
      }),
      { purposes: 1 },
    );
  });
});

describe('PdpaConsentService.getGrantedPurposes', () => {
  const build = () => {
    const exec = jest.fn();
    const lean = jest.fn(() => ({ exec }));
    const sort = jest.fn(() => ({ lean }));
    // `find` (linked-install scan) has its own chain because it adds .limit().
    const findExec = jest.fn().mockResolvedValue([]);
    const findLean = jest.fn(() => ({ exec: findExec }));
    // Param is declared so the assertion on the scan bound can read
    // `mock.calls[0][0]`; without it TS infers an empty argument tuple.
    const findLimit = jest.fn((limit: number) => {
      void limit;
      return { lean: findLean };
    });
    const findSort = jest.fn(() => ({ limit: findLimit }));
    const consentModel = {
      create: jest.fn(),
      findOne: jest.fn(() => ({ sort })),
      find: jest.fn(() => ({ sort: findSort })),
    };
    const decisionCache = {
      getOrCompute: jest.fn(
        async (
          _key: unknown,
          compute: () => Promise<boolean>,
        ): Promise<boolean> => compute(),
      ),
      invalidate: jest.fn(),
    };
    const service = new PdpaConsentService(
      new MongoPdpaConsentAdapter(consentModel as never),
      decisionCache as unknown as ConsentDecisionCacheService,
      undefined,
    );
    return { service, consentModel, exec, sort, findExec, findLimit, findSort };
  };

  it('given no consentId and no userId > then fails closed with missing_consent_id', async () => {
    const { service, consentModel } = build();

    await expect(service.getGrantedPurposes({})).resolves.toEqual({
      ok: false,
      deny_reason: 'missing_consent_id',
    });
    expect(consentModel.findOne).not.toHaveBeenCalled();
  });

  it('given identifiers but no durable row > then fails closed with missing_decision_row', async () => {
    const { service, exec } = build();
    exec.mockResolvedValue(null);

    await expect(
      service.getGrantedPurposes({ consentId: 'install-missing' }),
    ).resolves.toEqual({
      ok: false,
      deny_reason: 'missing_decision_row',
    });
  });

  it('given a lookup error > then fails closed with lookup_error', async () => {
    const { service, exec } = build();
    exec.mockRejectedValue(new Error('mongo unavailable'));

    await expect(
      service.getGrantedPurposes({ consentId: 'install-abc' }),
    ).resolves.toEqual({
      ok: false,
      deny_reason: 'lookup_error',
    });
  });

  it('given a consent row > then returns canonical granted purposes only', async () => {
    const { service, consentModel, exec, sort } = build();
    exec.mockResolvedValue({
      purposes: [
        { purposeCode: 'ANALYTICS_TRACKING', granted: true },
        { purposeCode: 'MARKETING_ANALYTICS', granted: false },
        { purposeCode: 'CASHBACK_TRACKING', granted: true },
      ],
    });

    const result = await service.getGrantedPurposes({
      consentId: 'install-abc',
    });

    expect(result).toEqual({
      ok: true,
      purposes: new Set(['product_analytics', 'essential']),
    });
    expect(consentModel.findOne).toHaveBeenCalledWith(
      {
        consentId: 'install-abc',
        method: { $ne: 'ACCOUNT_LINK' },
      },
      { purposes: 1 },
    );
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  it('skips ACCOUNT_LINK rows when resolving the latest grant set', async () => {
    const { service, consentModel, exec } = build();
    const userId = new Types.ObjectId().toHexString();
    exec.mockResolvedValueOnce(null).mockResolvedValueOnce({
      purposes: [{ purposeCode: 'product_analytics', granted: true }],
    });

    const result = await service.getGrantedPurposes({
      consentId: 'install-abc',
      userId,
    });

    expect(result).toEqual({
      ok: true,
      purposes: new Set(['product_analytics']),
    });
    expect(consentModel.findOne).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        userId: expect.any(Types.ObjectId),
        method: { $ne: 'ACCOUNT_LINK' },
      }),
      { purposes: 1 },
    );
  });

  // #1465 — the consent decision row (banner / in-app onboarding) is written
  // pre-login and carries NO userId; the only row that reliably carries userId
  // is the ACCOUNT_LINK row, which is excluded from decision lookups. A server
  // call site with just { userId } therefore matched nothing, deterministically,
  // for every member who consented before signing in — the normal flow.
  //
  // The bridge maps userId -> every consentId that account has linked, then
  // resolves the LATEST DECISION across all of them. Resolving by link recency
  // instead would let a newer revocation on one device lose to an older grant
  // on another.
  describe('account-link bridge for server-side callers (userId only)', () => {
    it('given only a userId whose decision row is keyed by consentId > then resolves via the ACCOUNT_LINK bridge', async () => {
      const { service, consentModel, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      exec
        // 1. direct userId lookup — the decision row has no userId, so null
        .mockResolvedValueOnce(null)
        // 2. the real decision, resolved across the linked consentIds
        .mockResolvedValueOnce({
          purposes: [
            { purposeCode: 'ANALYTICS_TRACKING', granted: true },
            { purposeCode: 'MARKETING_ANALYTICS', granted: false },
          ],
        });
      findExec.mockResolvedValue([{ consentId: 'install-abc' }]);

      const result = await service.getGrantedPurposes({ userId });

      expect(result).toEqual({
        ok: true,
        purposes: new Set(['product_analytics']),
      });
      expect(consentModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: expect.any(Types.ObjectId),
          method: 'ACCOUNT_LINK',
        }),
        { consentId: 1 },
      );
      expect(consentModel.findOne).toHaveBeenNthCalledWith(
        2,
        {
          consentId: { $in: ['install-abc'] },
          method: { $ne: 'ACCOUNT_LINK' },
        },
        { purposes: 1 },
      );
    });

    it('given several linked installs > then the latest DECISION wins, not the latest link', async () => {
      const { service, consentModel, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      // Device B was linked most recently, but the newest decision is the
      // revocation the user made back on device A. That revocation must win.
      findExec.mockResolvedValue([
        { consentId: 'install-B' },
        { consentId: 'install-A' },
      ]);
      exec.mockResolvedValueOnce(null).mockResolvedValueOnce({
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: false }],
      });

      const result = await service.getGrantedPurposes({ userId });

      expect(result).toEqual({ ok: true, purposes: new Set() });
      // One query over ALL linked installs, ordered by decision recency —
      // never one query per install, and never "whichever install linked last".
      expect(consentModel.findOne).toHaveBeenNthCalledWith(
        2,
        {
          consentId: { $in: ['install-B', 'install-A'] },
          method: { $ne: 'ACCOUNT_LINK' },
        },
        { purposes: 1 },
      );
      expect(consentModel.findOne).toHaveBeenCalledTimes(2);
    });

    it('deduplicates repeated consentIds so one install cannot dominate the scan', async () => {
      const { service, consentModel, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      // Historical linkConsentToUser versions appended on every login, so the
      // same install can legitimately remain duplicated in production data.
      findExec.mockResolvedValue([
        { consentId: 'install-A' },
        { consentId: 'install-A' },
        { consentId: '  install-A  ' },
        { consentId: 'install-B' },
        { consentId: '' },
        {},
      ]);
      exec.mockResolvedValueOnce(null).mockResolvedValueOnce({
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
      });

      await service.getGrantedPurposes({ userId });

      expect(consentModel.findOne).toHaveBeenNthCalledWith(
        2,
        {
          consentId: { $in: ['install-A', 'install-B'] },
          method: { $ne: 'ACCOUNT_LINK' },
        },
        { purposes: 1 },
      );
    });

    it('bounds the linked-install scan so an old account cannot unbounded-scan', async () => {
      const { service, findLimit, findSort } = build();
      const userId = new Types.ObjectId().toHexString();

      await service.getGrantedPurposes({ userId });

      expect(findSort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
      expect(findLimit).toHaveBeenCalledWith(expect.any(Number));
      expect(findLimit.mock.calls[0][0]).toBeLessThanOrEqual(50);
    });

    it('given linked installs but no decision under any of them > then missing_decision_row, never ACCOUNT_LINK purposes', async () => {
      const { service, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      findExec.mockResolvedValue([{ consentId: 'install-abc' }]);
      exec.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

      await expect(service.getGrantedPurposes({ userId })).resolves.toEqual({
        ok: false,
        deny_reason: 'missing_decision_row',
      });
    });

    it('given no ACCOUNT_LINK row at all > then fails closed with missing_link_row', async () => {
      const { service, consentModel, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      exec.mockResolvedValueOnce(null);
      findExec.mockResolvedValue([]);

      await expect(service.getGrantedPurposes({ userId })).resolves.toEqual({
        ok: false,
        deny_reason: 'missing_link_row',
      });
      expect(consentModel.findOne).toHaveBeenCalledTimes(1);
    });

    it('given the direct userId lookup already found a decision > then the bridge never runs', async () => {
      const { service, consentModel, exec } = build();
      const userId = new Types.ObjectId().toHexString();
      exec.mockResolvedValueOnce({
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
      });

      const result = await service.getGrantedPurposes({ userId });

      expect(result).toEqual({
        ok: true,
        purposes: new Set(['product_analytics']),
      });
      expect(consentModel.find).not.toHaveBeenCalled();
    });

    // Blast-radius guard: the bridge exists for callers that have no consentId
    // to offer (webhooks, cron, the outbox). A caller that DID supply one is
    // naming a specific install, and inheriting a different install's grant
    // would change behaviour on HTTP paths that were never part of #1465.
    it('given a caller-supplied consentId that misses > then the bridge does NOT run', async () => {
      const { service, consentModel, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      exec.mockResolvedValue(null);
      findExec.mockResolvedValue([{ consentId: 'install-other' }]);

      await expect(
        service.getGrantedPurposes({ consentId: 'install-fresh', userId }),
      ).resolves.toEqual({ ok: false, deny_reason: 'missing_decision_row' });
      expect(consentModel.find).not.toHaveBeenCalled();
    });

    it('given a bridge lookup error > then fails closed with lookup_error', async () => {
      const { service, exec, findExec } = build();
      const userId = new Types.ObjectId().toHexString();
      exec.mockResolvedValueOnce(null);
      findExec.mockRejectedValue(new Error('mongo unavailable'));

      await expect(service.getGrantedPurposes({ userId })).resolves.toEqual({
        ok: false,
        deny_reason: 'lookup_error',
      });
    });
  });

  // #1495 — `missing_row` conflated two states needing OPPOSITE responses:
  // "this account has no linked install" (an auth-wiring bug, #1496) and
  // "it has one, but nobody ever recorded a decision under it" (working as
  // intended). One reason for both made a broken auth route and a legitimate
  // residual indistinguishable in the metric, so nobody could tell whether the
  // #1465 fix had worked.
  describe('deny reason distinguishes a missing link from a missing decision', () => {
    it('given a userId with no ACCOUNT_LINK row at all > then missing_link_row', async () => {
      const { service, findExec, exec } = build();
      const userId = new Types.ObjectId().toHexString();
      exec.mockResolvedValueOnce(null);
      findExec.mockResolvedValue([]);

      await expect(service.getGrantedPurposes({ userId })).resolves.toEqual({
        ok: false,
        deny_reason: 'missing_link_row',
      });
    });

    it('given linked installs but no decision under any of them > then missing_decision_row', async () => {
      const { service, findExec, exec } = build();
      const userId = new Types.ObjectId().toHexString();
      findExec.mockResolvedValue([{ consentId: 'install-abc' }]);
      exec.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

      await expect(service.getGrantedPurposes({ userId })).resolves.toEqual({
        ok: false,
        deny_reason: 'missing_decision_row',
      });
    });

    it('given a caller-supplied consentId that misses > then missing_decision_row, not missing_link_row', async () => {
      // The bridge does not run for these callers, so "no link" is not the
      // explanation - they named an install and it had no decision.
      const { service, exec } = build();
      exec.mockResolvedValue(null);

      await expect(
        service.getGrantedPurposes({ consentId: 'install-fresh' }),
      ).resolves.toEqual({ ok: false, deny_reason: 'missing_decision_row' });
    });

    it('still fails closed on a lookup error rather than reporting a missing row', async () => {
      const { service, exec } = build();
      exec.mockRejectedValue(new Error('mongo unavailable'));

      await expect(
        service.getGrantedPurposes({ consentId: 'install-abc' }),
      ).resolves.toEqual({ ok: false, deny_reason: 'lookup_error' });
    });
  });
});

describe('PdpaConsentService.linkConsentToUser', () => {
  const build = () => {
    const created = { _id: new Types.ObjectId() };
    const consentModel = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn().mockResolvedValue(created),
    };
    const decisionCache = {
      getOrCompute: jest.fn(
        async (
          _key: unknown,
          compute: () => Promise<boolean>,
        ): Promise<boolean> => compute(),
      ),
      invalidate: jest.fn(),
    };
    const service = new PdpaConsentService(
      new MongoPdpaConsentAdapter(consentModel as never),
      decisionCache as unknown as ConsentDecisionCacheService,
      undefined,
    );
    return { service, consentModel, created, decisionCache };
  };

  it('upserts one ACCOUNT_LINK row for the exact consentId and userId', async () => {
    const { service, consentModel, created, decisionCache } = build();
    const userId = new Types.ObjectId().toHexString();

    const result = await service.linkConsentToUser('install-abc', userId);

    expect(consentModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        consentId: 'install-abc',
        method: 'ACCOUNT_LINK',
        userId: expect.any(Types.ObjectId),
      }),
      {
        $setOnInsert: expect.objectContaining({
          _id: expect.any(Types.ObjectId),
          consentId: 'install-abc',
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
          userId: expect.any(Types.ObjectId),
        }),
      },
      expect.objectContaining({ returnDocument: 'after', upsert: true }),
    );
    expect(String(consentModel.findOneAndUpdate.mock.calls[0][0].userId)).toBe(
      userId,
    );
    expect(decisionCache.invalidate).toHaveBeenCalledWith({
      consentId: 'install-abc',
      userId,
    });
    expect(result).toEqual({ linked: true, id: created._id.toString() });
    expect(
      (
        consentModel.findOneAndUpdate.mock.calls[0][1].$setOnInsert
          ._id as Types.ObjectId
      ).toHexString(),
    ).toBe(accountLinkObjectId('install-abc', userId).toHexString());
  });

  it('uses the same deterministic insert id for repeated exact identities', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();

    await service.linkConsentToUser('install-abc', userId);
    await service.linkConsentToUser('install-abc', userId);

    const firstId = consentModel.findOneAndUpdate.mock.calls[0][1].$setOnInsert
      ._id as Types.ObjectId;
    const secondId = consentModel.findOneAndUpdate.mock.calls[1][1].$setOnInsert
      ._id as Types.ObjectId;
    expect(firstId.toHexString()).toBe(secondId.toHexString());
  });

  it('canonicalizes equivalent ObjectId casing before deriving the race key', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();

    await service.linkConsentToUser('install-abc', userId);
    await service.linkConsentToUser('install-abc', userId.toUpperCase());

    const firstId = consentModel.findOneAndUpdate.mock.calls[0][1].$setOnInsert
      ._id as Types.ObjectId;
    const secondId = consentModel.findOneAndUpdate.mock.calls[1][1].$setOnInsert
      ._id as Types.ObjectId;
    expect(firstId.toHexString()).toBe(secondId.toHexString());
  });

  it('resolves a cross-replica duplicate-key race only for the exact committed tuple', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();
    consentModel.findOneAndUpdate.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: 11000 }),
    );
    consentModel.findOne.mockImplementationOnce(
      async (filter: { _id: Types.ObjectId }) => ({ _id: filter._id }),
    );

    await expect(
      service.linkConsentToUser('install-abc', userId),
    ).resolves.toMatchObject({ linked: true });
    expect(consentModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: expect.any(Types.ObjectId),
        consentId: 'install-abc',
        method: 'ACCOUNT_LINK',
        userId: expect.any(Types.ObjectId),
      }),
    );
  });

  it('does not hide a duplicate-key collision that is not the exact tuple', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();
    const duplicate = Object.assign(new Error('duplicate key'), {
      code: 11000,
    });
    consentModel.findOneAndUpdate.mockRejectedValueOnce(duplicate);
    consentModel.findOne.mockResolvedValueOnce(null);

    await expect(service.linkConsentToUser('install-abc', userId)).rejects.toBe(
      duplicate,
    );
  });

  it('skips when consentId is blank', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();

    await expect(service.linkConsentToUser('  ', userId)).resolves.toEqual({
      linked: false,
    });
    expect(consentModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('skips an oversized consentId before it reaches Mongo', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();

    await expect(
      service.linkConsentToUser('c'.repeat(201), userId),
    ).resolves.toEqual({ linked: false });
    expect(consentModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('skips when userId is not a valid ObjectId', async () => {
    const { service, consentModel } = build();

    await expect(
      service.linkConsentToUser('install-abc', 'not-an-objectid'),
    ).resolves.toEqual({ linked: false });
    expect(consentModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('PdpaConsentService.detachUserOnAccountDeletion', () => {
  const build = () => {
    const consentModel = {
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const decisionCache = {
      invalidate: jest.fn(),
    };
    const service = new PdpaConsentService(
      new MongoPdpaConsentAdapter(consentModel as never),
      decisionCache as unknown as ConsentDecisionCacheService,
      undefined,
    );
    return { service, consentModel, decisionCache };
  };

  it('detaches ACCOUNT_LINK rows and invalidates decision cache for the user', async () => {
    const { service, consentModel, decisionCache } = build();
    const userId = new Types.ObjectId();
    consentModel.deleteMany.mockResolvedValueOnce({ deletedCount: 2 });

    const result = await service.detachUserOnAccountDeletion(userId);

    expect(result).toEqual({ detached: 2 });
    expect(consentModel.deleteMany).toHaveBeenCalledWith(
      {
        userId,
        method: 'ACCOUNT_LINK',
      },
      { allowAccountLinkPurge: true },
    );
    expect(decisionCache.invalidate).toHaveBeenCalledWith({
      userId: userId.toHexString(),
    });
  });

  it('accepts string hex ObjectId', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();
    consentModel.deleteMany.mockResolvedValueOnce({ deletedCount: 1 });

    const result = await service.detachUserOnAccountDeletion(userId);

    expect(result).toEqual({ detached: 1 });
    expect(consentModel.deleteMany).toHaveBeenCalledWith(
      {
        userId: new Types.ObjectId(userId),
        method: 'ACCOUNT_LINK',
      },
      { allowAccountLinkPurge: true },
    );
  });

  it('skips and returns 0 detached when userId is invalid', async () => {
    const { service, consentModel, decisionCache } = build();

    const result = await service.detachUserOnAccountDeletion('not-valid-id');

    expect(result).toEqual({ detached: 0 });
    expect(consentModel.deleteMany).not.toHaveBeenCalled();
    expect(decisionCache.invalidate).not.toHaveBeenCalled();
  });
});
