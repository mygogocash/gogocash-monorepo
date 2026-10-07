import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { ACTIVE_OFFER_FILTER } from '../offer/active-offer-filter';
import { AffiliateTrackingService } from './affiliate-tracking.service';

describe('AffiliateTrackingService', () => {
  const userId = '68bf99fed9667685c1637607';

  function build(
    overrides: {
      offer?: Record<string, unknown> | null;
      enabled?: boolean;
      deeplink?: string;
      trusted?: boolean;
    } = {},
  ) {
    const offer =
      overrides.offer === undefined
        ? {
            offer_id: 5031,
            merchant_id: 103877,
            source: 'optimise',
            preview_url: 'https://merchant.example',
            tracking_link: 'https://tracking.example/c/5031',
            // #1516 — the default offer is REVIEWED. It used to omit this and
            // lean on the preview_url fallback, which encoded the old
            // catalogue-wide default of no reviewed domains anywhere. That
            // fallback now fails closed, and production carries a reviewed
            // domain on every mintable offer, so a fixture without one no
            // longer represents a normal offer. Tests that exercise the
            // UNREVIEWED path override `offer` and omit this deliberately.
            merchant_domains: ['merchant.example'],
          }
        : overrides.offer;
    const lean = jest.fn().mockResolvedValue(offer);
    const select = jest.fn().mockReturnValue({ lean });
    const offerModel = { findOne: jest.fn().mockReturnValue({ select }) };
    const provider = {
      isEnabled: jest.fn().mockReturnValue(overrides.enabled ?? true),
      mintTrackingLink: jest.fn().mockResolvedValue({
        deeplink: overrides.deeplink ?? 'https://tracking.example/member-link',
      }),
      isTrustedTrackingLink: jest
        .fn()
        .mockReturnValue(overrides.trusted ?? true),
    };
    const registry = { providerFor: jest.fn().mockReturnValue(provider) };
    return {
      offerModel,
      provider,
      service: new AffiliateTrackingService(
        offerModel as never,
        registry as never,
      ),
    };
  }

  it('validates the exact live provider offer before minting for the authenticated owner', async () => {
    const { service, offerModel, provider } = build();

    await expect(
      service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://merchant.example/product/1',
        },
        userId,
      ),
    ).resolves.toEqual({ deeplink: 'https://tracking.example/member-link' });

    // Reference the shared constant rather than restating its clauses, so a
    // future edit to the liveness rule propagates here instead of leaving this
    // test asserting a rule the mint no longer uses.
    expect(offerModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'optimise',
        offer_id: 5031,
        merchant_id: 103877,
        ...ACTIVE_OFFER_FILTER,
      }),
    );
    expect(provider.mintTrackingLink).toHaveBeenCalledWith({
      userId,
      offerId: 5031,
      merchantId: 103877,
      targetUrl: 'https://merchant.example/product/1',
    });
    expect(provider.isTrustedTrackingLink).toHaveBeenCalledWith(
      'https://tracking.example/member-link',
      'https://tracking.example/c/5031',
    );
  });

  it('accepts a safe cross-host redirect only through the provider authority contract', async () => {
    const { service, provider } = build({
      deeplink: 'https://clk.omgt1.com/member-link',
    });

    await expect(
      service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).resolves.toEqual({ deeplink: 'https://clk.omgt1.com/member-link' });
    expect(provider.isTrustedTrackingLink).toHaveBeenCalledWith(
      'https://clk.omgt1.com/member-link',
      'https://tracking.example/c/5031',
    );
  });

  // A brand created through admin's "Paste tracking URL" mode is stored as
  // `source: 'manual'` with no registered provider, so it renders to customers
  // but can never mint. The identity lookup misses (the caller asks for the
  // partner network the brand advertises), and the generic "not available"
  // conflated that with a genuinely absent offer — the same conflation #1503
  // split for `missing_row`. Ops needs to tell "nothing here" from "here, but
  // wired to no network".
  it('distinguishes an unmintable manual integration from a genuinely missing offer', async () => {
    const lean = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ source: 'manual' });
    const select = jest.fn().mockReturnValue({ lean });
    const offerModel = { findOne: jest.fn().mockReturnValue({ select }) };
    const registry = {
      providerFor: jest.fn((source: string) =>
        source === 'manual' ? null : { isEnabled: () => true },
      ),
    };
    const service = new AffiliateTrackingService(
      offerModel as never,
      registry as never,
    );

    await expect(
      service.mintForUser(
        {
          source: 'involve',
          offer_id: 116955730846111,
          merchant_id: 116955730846111,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'OFFER_MANUAL_NO_PROVIDER',
      }),
    });
  });

  it('keeps the generic refusal when no offer row exists at all', async () => {
    const lean = jest.fn().mockResolvedValue(null);
    const select = jest.fn().mockReturnValue({ lean });
    const offerModel = { findOne: jest.fn().mockReturnValue({ select }) };
    const registry = { providerFor: jest.fn().mockReturnValue(null) };
    const service = new AffiliateTrackingService(
      offerModel as never,
      registry as never,
    );

    await expect(
      service.mintForUser(
        { source: 'involve', offer_id: 999, merchant_id: 999, deeplink: '' },
        userId,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'OFFER_NOT_AVAILABLE',
        message: 'Affiliate offer is not available',
      }),
    });
  });

  it('names an inactive catalogue hit separately from a total miss', async () => {
    const lean = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ source: 'involve' });
    const select = jest.fn().mockReturnValue({ lean });
    const offerModel = { findOne: jest.fn().mockReturnValue({ select }) };
    const registry = {
      providerFor: jest.fn().mockReturnValue({ isEnabled: () => true }),
    };
    const service = new AffiliateTrackingService(
      offerModel as never,
      registry as never,
    );

    await expect(
      service.mintForUser(
        {
          source: 'involve',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'OFFER_NOT_ACTIVE' }),
    });
  });

  it('refuses non-positive mint identities before catalogue lookup', async () => {
    const offerModel = { findOne: jest.fn() };
    const registry = { providerFor: jest.fn() };
    const service = new AffiliateTrackingService(
      offerModel as never,
      registry as never,
    );

    await expect(
      service.mintForUser(
        { source: 'involve', offer_id: 0, merchant_id: 103877, deeplink: '' },
        userId,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MINT_IDENTITY_INVALID' }),
    });
    expect(offerModel.findOne).not.toHaveBeenCalled();
  });

  it('treats the exact stored coupon tracking link as a general mint', async () => {
    const { service, provider } = build();

    await service.mintForUser(
      {
        source: 'optimise',
        offer_id: 5031,
        merchant_id: 103877,
        deeplink: 'https://tracking.example/c/5031',
      },
      userId,
    );

    expect(provider.mintTrackingLink).toHaveBeenCalledWith({
      userId,
      offerId: 5031,
      merchantId: 103877,
      targetUrl: undefined,
    });
  });

  it('accepts legacy Involve offers whose source field is absent', async () => {
    const { service, offerModel } = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        tracking_link: 'https://tracking.example/c/5031',
      },
    });

    await service.mintForUser(
      {
        source: 'involve',
        offer_id: 5031,
        merchant_id: 103877,
        deeplink: '',
      },
      userId,
    );

    expect(offerModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: [{ source: 'involve' }, { source: { $exists: false } }],
      }),
    );
  });

  it('rejects a caller-supplied source/id tuple that is not a live catalog row', async () => {
    const { service, provider } = build({ offer: null });

    await expect(
      service.mintForUser(
        {
          source: 'accesstrade',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('rejects a destination outside the authoritative merchant host', async () => {
    const { service, provider } = build();

    await expect(
      service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://attacker.example/phish',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.mintTrackingLink).not.toHaveBeenCalled();
  });

  /**
   * The diagnostic log added for the 2026-08-07 TikTok Shop failure must name the
   * host and NOTHING else. The rejected URL is member-supplied, so its path and
   * query string can identify the member (PDPA/GDPR/CCPA), and the tempting
   * "improvement" — interpolating providerTargetUrl instead of its host — looks
   * like a one-word change and would leak on every rejection. Nothing else in the
   * suite fails if that happens, which is why this asserts on the emitted string.
   */
  it('logs only the host of a rejected product URL, never its path or query', async () => {
    const { service } = build();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    try {
      await expect(
        service.mintForUser(
          {
            source: 'optimise',
            offer_id: 5031,
            merchant_id: 103877,
            deeplink:
              'https://attacker.example/checkout?uid=member-42&email=a%40b.co&token=secret',
          },
          userId,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('attacker.example');
      // The whole point: no path, no query, no member identifiers.
      expect(logged).not.toContain('/checkout');
      expect(logged).not.toContain('uid=member-42');
      expect(logged).not.toContain('email=');
      expect(logged).not.toContain('token=secret');
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * A malformed `merchant_domains` container must reach production logs at warn,
   * not debug. The caller used to decide "did we fall back?" by comparing
   * `discarded.length` against `offer.merchant_domains?.length` — which on a
   * scalar string is the STRING length (`'tiktok.com'` → 10), never 1. So the
   * one shape that most needs reporting scored as a partial drop and was logged
   * at debug, i.e. invisible on Railway. The reviewed-authorities helper now
   * reports the fallback itself instead of the caller re-deriving it from a raw
   * value whose shape it cannot trust.
   */
  it('warns at warn level when merchant_domains is malformed, not debug', async () => {
    const { service } = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'optimise',
        preview_url: 'https://merchant.example',
        tracking_link: 'https://tracking.example/c/5031',
        // Scalar, not an array — what a raw write or the other stack can leave.
        merchant_domains: 'tiktok.com',
      },
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const debug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => undefined);

    try {
      // A GENERAL mint, so this asserts the diagnostic on a path that is not
      // already failing. It used to pass a product URL on the merchant's own
      // host, which worked only because the preview_url fallback authorized it;
      // #1516 closed that, and the malformed-container warning is about the
      // container, not about whether one particular link is accepted.
      await service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      );

      const warned = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(warned).toMatch(/not an array: string/);
      // #1516 — a malformed container leaves NO authority for any source now,
      // where this used to report a surviving preview_url fallback.
      expect(warned).toMatch(/no merchant authority remains/);
      expect(warned).not.toMatch(/falling back to preview_url/);
      const debugged = debug.mock.calls.map((c) => String(c[0])).join('\n');
      expect(debugged).not.toMatch(/not an array/);
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  /*
   * #1835 — the branch that reported nothing.
   *
   * Every diagnostic above is gated on `discarded.length > 0`. An offer with NO
   * `merchant_domains` discards nothing, so it skipped all of them and fell back
   * to preview_url in complete silence. Measured 2026-08-15 that is not a corner
   * case: the field is absent from all 262 offer documents, so this was the path
   * every mintable offer took.
   */
  describe('unreviewed merchant authority reporting (#1835)', () => {
    /**
     * THE LOG-VOLUME FENCE. Do not relax this to "at least one".
     *
     * `resolveMintTarget` is reached on every click-out AND every mint status
     * poll. At 187 unconfigured offers, a per-mint warn here emits in proportion
     * to member traffic — which is exactly why the partial-drop branch above was
     * deliberately left at debug. If this assertion ever fails, someone has made
     * the emission per-event again and the Railway bill scales with clicks.
     */
    it('warns once per offer, not once per mint', async () => {
      const { service } = build({
        offer: {
          offer_id: 5031,
          merchant_id: 103877,
          source: 'optimise',
          preview_url: 'https://merchant.example',
          tracking_link: 'https://tracking.example/c/5031',
          // No merchant_domains key at all — production's actual shape.
        },
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        // General mints: this fence counts EMISSIONS per resolveMintTarget
        // call, and an unreviewed offer now rejects product URLs outright
        // (#1516), which would abort the loop before the third call.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await service.mintForUser(
            {
              source: 'optimise',
              offer_id: 5031,
              merchant_id: 103877,
              deeplink: '',
            },
            userId,
          );
        }

        const authorityWarns = warn.mock.calls
          .map((call) => String(call[0]))
          .filter((line) => line.includes('#1835'));
        expect(authorityWarns).toHaveLength(1);
        expect(authorityWarns[0]).toMatch(/no reviewed merchant_domains/);
        // #1516 — no fallback survives, so the message says so outright.
        expect(authorityWarns[0]).toMatch(/authorizes no product URL at all/);
        expect(authorityWarns[0]).not.toMatch(/preview_url is its only/);
      } finally {
        warn.mockRestore();
      }
    });

    /*
     * Accesstrade's fallback is `[]` by design — its preview_url historically
     * held a run_tracking endpoint, not the advertiser. Naming preview_url to
     * that operator sends them to the one field the mint refuses to read for
     * their source, which is the mistake the helper's own comment warns about.
     */
    it('never points an accesstrade operator at preview_url', async () => {
      const { service } = build({
        offer: {
          offer_id: 7781,
          merchant_id: 220011,
          source: 'accesstrade',
          preview_url: 'https://run.accesstrade.example/redirect',
          tracking_link: 'https://tracking.example/c/7781',
        },
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        // A general mint carries an EMPTY deeplink, not an absent one —
        // `resolveMintTarget` calls `request.deeplink.trim()` unguarded. With
        // no product URL the host check is skipped, so this asserts the
        // diagnostic rather than the rejection it would otherwise cause.
        await service.mintForUser(
          {
            source: 'accesstrade',
            offer_id: 7781,
            merchant_id: 220011,
            deeplink: '',
          },
          userId,
        );

        const line = warn.mock.calls
          .map((call) => String(call[0]))
          .find((entry) => entry.includes('#1835'));
        expect(line).toMatch(/EVERY product link will be rejected/);
        expect(line).not.toMatch(/preview_url is its only/);
      } finally {
        warn.mockRestore();
      }
    });

    /*
     * The empty-preview_url case both the count and the copy can get wrong:
     * `reviewedMerchantAuthorities` returns `[offer.preview_url]` for a
     * non-accesstrade source without checking it holds anything, so the array
     * has length 1 while containing nothing usable. Length alone would call
     * that a working fallback.
     */
    it('reports no usable authority when preview_url is missing too', async () => {
      const { service } = build({
        offer: {
          offer_id: 6100,
          merchant_id: 500,
          source: 'involve',
          tracking_link: 'https://tracking.example/c/6100',
        },
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        await service.mintForUser(
          {
            source: 'involve',
            offer_id: 6100,
            merchant_id: 500,
            deeplink: '',
          },
          userId,
        );

        const line = warn.mock.calls
          .map((call) => String(call[0]))
          .find((entry) => entry.includes('#1835'));
        expect(line).toMatch(/authorizes no product URL at all/);
      } finally {
        warn.mockRestore();
      }
    });

    /*
     * #1516's blast radius, pinned in both directions.
     *
     * Failing closed had to be narrow: an unreviewed offer must stop
     * authorizing PRODUCT links while a general click-out keeps working, since
     * authorities are only consulted when the caller supplied a target URL. If
     * the first assertion ever flips, an unreviewed offer has started trusting
     * a partner-supplied host again; if the second flips, fail-closed has
     * spread to general mints and taken the whole offer offline.
     */
    it('rejects a product URL but still mints a general click-out', async () => {
      const unreviewed = {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'optimise',
        preview_url: 'https://merchant.example',
        tracking_link: 'https://tracking.example/c/5031',
      };

      const rejecting = build({ offer: unreviewed });
      await expect(
        rejecting.service.mintForUser(
          {
            source: 'optimise',
            offer_id: 5031,
            merchant_id: 103877,
            // The preview_url's OWN host — accepted before #1516.
            deeplink: 'https://merchant.example/product/1',
          },
          userId,
        ),
      ).rejects.toThrow(/does not match the selected merchant/);

      const general = build({ offer: unreviewed });
      await expect(
        general.service.mintForUser(
          {
            source: 'optimise',
            offer_id: 5031,
            merchant_id: 103877,
            deeplink: '',
          },
          userId,
        ),
      ).resolves.toEqual({ deeplink: 'https://tracking.example/member-link' });
    });

    it('stays silent for an offer that has reviewed domains', async () => {
      const { service } = build({
        offer: {
          offer_id: 5031,
          merchant_id: 103877,
          source: 'optimise',
          preview_url: 'https://merchant.example',
          tracking_link: 'https://tracking.example/c/5031',
          merchant_domains: ['merchant.example'],
        },
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        await service.mintForUser(
          {
            source: 'optimise',
            offer_id: 5031,
            merchant_id: 103877,
            deeplink: 'https://merchant.example/product/1',
          },
          userId,
        );

        expect(
          warn.mock.calls
            .map((call) => String(call[0]))
            .filter((line) => line.includes('#1835')),
        ).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('rejects an Accesstrade product target until an admin reviews its merchant domain', async () => {
    const { service, provider } = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'accesstrade',
        tracking_link: 'https://accesstrade.example/member/5031',
      },
      deeplink: 'https://accesstrade.example/member-link',
    });

    await expect(
      service.mintForUser(
        {
          source: 'accesstrade',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://merchant.example/product/1',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('allows an Accesstrade product target under an admin-reviewed merchant domain', async () => {
    const { service, provider } = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'accesstrade',
        merchant_domains: ['merchant.example'],
        tracking_link: 'https://accesstrade.example/member/5031',
      },
      deeplink: 'https://accesstrade.example/member-link',
    });

    await expect(
      service.mintForUser(
        {
          source: 'accesstrade',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://shop.merchant.example/product/1',
        },
        userId,
      ),
    ).resolves.toEqual({
      deeplink: 'https://accesstrade.example/member-link',
    });
    expect(provider.mintTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUrl: 'https://shop.merchant.example/product/1',
      }),
    );
  });

  it('accepts a merchant-owned short domain for the selected merchant', async () => {
    // Shopee's own share sheet emits shp.ee links, and the app lists shp.ee as
    // supported GoLink input. The authority is shopee.co.th, which a bare
    // hostname suffix test can never match — so the member was told their link
    // "does not match the selected merchant" and shopped untracked instead.
    const { service, provider } = build({
      offer: {
        offer_id: 5044,
        merchant_id: 103990,
        source: 'involve',
        preview_url: 'https://shopee.co.th/daily-deals',
        tracking_link: 'https://invol.co/c/5044',
        // #1516 — the shp.ee alias resolves only through a reviewed
        // authority, never the preview_url fallback.
        merchant_domains: ['shopee.co.th'],
      },
      deeplink: 'https://invol.co/member-link',
    });

    await expect(
      service.mintForUser(
        {
          source: 'involve',
          offer_id: 5044,
          merchant_id: 103990,
          deeplink: 'https://shp.ee/aBcD123',
        },
        userId,
      ),
    ).resolves.toEqual({ deeplink: 'https://invol.co/member-link' });
    expect(provider.mintTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ targetUrl: 'https://shp.ee/aBcD123' }),
    );
  });

  it('fails closed on the device-rejected campaign product short link', async () => {
    // #1410 / #2254 FAIL (5 Sep Seeker): involve 5031/103877 mints still land
    // on Shopee HomeActivity_, so product-targeted mints for that exact
    // campaign must stop at the boundary instead of silently untracking.
    const { service, provider } = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'involve',
        preview_url: 'https://shopee.co.th/daily-deals',
        tracking_link: 'https://invol.co/c/5031',
        // #1516 — the alias table maps a REVIEWED authority to its short
        // domain. This used to reach shopee.co.th through the preview_url
        // fallback; with that closed, the authority has to be reviewed, which
        // is also how every production Shopee offer now looks.
        merchant_domains: ['shopee.co.th'],
      },
      deeplink: 'https://invol.co/member-link',
    });

    await expect(
      service.mintForUser(
        {
          source: 'involve',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://shp.ee/aBcD123',
        },
        userId,
      ),
    ).rejects.toMatchObject({
      response: {
        message:
          'Cashback tracking cannot preserve this product destination yet.',
        code: 'AFFILIATE_DESTINATION_UNVERIFIED',
      },
    });
    expect(provider.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('rejects a merchant-owned short domain under a different merchant', async () => {
    // The alias is keyed on the authority the catalog named for THIS offer.
    // Flattening it into a global list would let any offer mint a Shopee
    // target, which is the regression this pins.
    const { service, provider } = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'optimise',
        preview_url: 'https://merchant.example',
        tracking_link: 'https://tracking.example/c/5031',
      },
    });

    await expect(
      service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://shp.ee/aBcD123',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(provider.mintTrackingLink).not.toHaveBeenCalled();
  });

  it('rejects escalation from an offer subdomain to its shared parent host', async () => {
    const target = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'optimise',
        preview_url: 'https://merchant.shared.example',
        tracking_link: 'https://tracking.shared.example/c/5031',
      },
    });
    await expect(
      target.service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://shared.example/product',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(target.provider.mintTrackingLink).not.toHaveBeenCalled();

    const output = build({
      offer: {
        offer_id: 5031,
        merchant_id: 103877,
        source: 'optimise',
        preview_url: 'https://merchant.shared.example',
        tracking_link: 'https://tracking.shared.example/c/5031',
      },
      deeplink: 'https://shared.example/member-link',
      trusted: false,
    });
    await expect(
      output.service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('fails closed when the provider is disabled or returns an unsafe URL', async () => {
    const disabled = build({ enabled: false });
    await expect(
      disabled.service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const unsafe = build({ deeplink: 'javascript:alert(1)' });
    await expect(
      unsafe.service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const privateHost = build({ deeplink: 'http://127.0.0.1/internal' });
    await expect(
      privateHost.service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const wrongProviderHost = build({
      deeplink: 'https://other-tracker.example/member-link',
      trusted: false,
    });
    await expect(
      wrongProviderHost.service.mintForUser(
        {
          source: 'optimise',
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: '',
        },
        userId,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  // #1331 — a slow provider must not wall the member. The mint answers within a
  // budget, keeps running, and the client polls the cache-only status read.
  describe('non-blocking mint (#1331)', () => {
    const request = {
      source: 'optimise' as const,
      offer_id: 5031,
      merchant_id: 103877,
      deeplink: '',
    };

    /** A pollable provider: mint resolution is controlled by the test. */
    function buildPollable(options: {
      mint?: Promise<{ deeplink: string }>;
      cached?: { deeplink: string } | null;
    }) {
      const lean = jest.fn().mockResolvedValue({
        offer_id: 5031,
        merchant_id: 103877,
        source: 'optimise',
        preview_url: 'https://merchant.example',
        tracking_link: 'https://tracking.example/c/5031',
      });
      const offerModel = {
        findOne: jest
          .fn()
          .mockReturnValue({ select: jest.fn().mockReturnValue({ lean }) }),
      };
      const provider = {
        isEnabled: jest.fn().mockReturnValue(true),
        mintTrackingLink: jest
          .fn()
          .mockReturnValue(
            options.mint ??
              Promise.resolve({ deeplink: 'https://tracking.example/fast' }),
          ),
        isTrustedTrackingLink: jest.fn().mockReturnValue(true),
        readCachedTrackingLink: jest
          .fn()
          .mockResolvedValue(options.cached ?? null),
      };
      return {
        provider,
        service: new AffiliateTrackingService(
          offerModel as never,
          { providerFor: jest.fn().mockReturnValue(provider) } as never,
        ),
      };
    }

    it('returns the link inside the budget when the provider is fast', async () => {
      const { service } = buildPollable({});

      await expect(
        service.mintForUserWithinBudget(request, userId, 1_000),
      ).resolves.toEqual({
        status: 'ready',
        // #3109 — client-facing URL carries secured aff_sub3 after mint.
        deeplink: expect.stringMatching(
          /^https:\/\/tracking\.example\/fast\?aff_sub3=t_[0-9a-f]{24}$/,
        ),
      });
    });

    it('answers pending when the provider outruns the budget, and lets the mint finish', async () => {
      let settle: (value: { deeplink: string }) => void = () => undefined;
      const slow = new Promise<{ deeplink: string }>((resolve) => {
        settle = resolve;
      });
      const { service, provider } = buildPollable({ mint: slow });

      await expect(
        service.mintForUserWithinBudget(request, userId, 5),
      ).resolves.toEqual({ status: 'pending' });

      // Exactly ONE provider call: answering early must never re-mint, or it
      // would double-spend the 1,000-unique/30-day provider cap.
      expect(provider.mintTrackingLink).toHaveBeenCalledTimes(1);
      settle({ deeplink: 'https://tracking.example/late' });
      await slow;
    });

    it('a background mint that fails after the budget cannot reject unhandled', async () => {
      // Rejects AFTER the response budget: by then there is no request left to
      // surface on, so the service must log it rather than leak an
      // unhandledRejection (which would take the process down).
      const failing = new Promise<{ deeplink: string }>((_resolve, reject) => {
        setTimeout(() => reject(new Error('provider down')), 20);
      });
      const { service } = buildPollable({ mint: failing });

      await expect(
        service.mintForUserWithinBudget(request, userId, 5),
      ).resolves.toEqual({ status: 'pending' });

      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    it('surfaces a real rejection instead of masquerading it as pending', async () => {
      const unavailable = build({ offer: null });

      await expect(
        unavailable.service.mintForUserWithinBudget(request, userId, 1_000),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('keeps the blocking contract for a provider that cannot be polled', async () => {
      // The default build() provider has no readCachedTrackingLink, so a 202
      // would strand the client polling something it can never read.
      const { service } = build();

      await expect(
        service.mintForUserWithinBudget(request, userId, 1),
      ).resolves.toEqual({
        status: 'ready',
        deeplink: expect.stringMatching(
          /^https:\/\/tracking\.example\/member-link\?aff_sub3=t_[0-9a-f]{24}$/,
        ),
      });
    });

    it('status > reports pending while nothing is cached yet', async () => {
      const { service } = buildPollable({ cached: null });

      await expect(service.readMintStatus(request, userId)).resolves.toEqual({
        status: 'pending',
      });
    });

    it('status > returns the cached link without minting again', async () => {
      const { service, provider } = buildPollable({
        cached: { deeplink: 'https://tracking.example/cached' },
      });

      await expect(service.readMintStatus(request, userId)).resolves.toEqual({
        status: 'ready',
        deeplink: 'https://tracking.example/cached',
      });
      expect(provider.mintTrackingLink).not.toHaveBeenCalled();
      expect(provider.readCachedTrackingLink).toHaveBeenCalledWith({
        userId,
        offerId: 5031,
        merchantId: 103877,
        targetUrl: undefined,
      });
    });

    it('status > refuses a cached link the network would not vouch for', async () => {
      const { service, provider } = buildPollable({
        cached: { deeplink: 'https://evil.example/steal' },
      });
      provider.isTrustedTrackingLink.mockReturnValue(false);

      await expect(
        service.readMintStatus(request, userId),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('status > is unavailable for a network with no cache-only read', async () => {
      const { service } = build();

      await expect(
        service.readMintStatus(request, userId),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  /**
   * #3054: TikTok Shop TH (offer 5005) Shop now. A mint with no destination
   * gets the network's default link, which on iPhone opened the TikTok web page
   * and then the For You feed instead of a product. An admin can set the offer's
   * Shop now page (`shop_now_url`, a product page on a reviewed merchant
   * domain), and a general mint then targets it, the same path a pasted product
   * link already takes.
   */
  describe('Shop now page (#3054)', () => {
    const shopNowUrl =
      'https://shop.tiktok.com/view/product/1730422880263113480?region=TH';
    const tiktokOffer = {
      offer_id: 5005,
      merchant_id: 103851,
      source: 'involve',
      preview_url: 'https://shop.tiktok.com',
      tracking_link: 'https://invl.us/c/5005',
      merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
      shop_now_url: shopNowUrl,
    };
    const generalRequest = {
      source: 'involve' as const,
      offer_id: 5005,
      merchant_id: 103851,
      deeplink: '',
    };

    it('targets the Shop now page when the member picked no product', async () => {
      const { service, provider, offerModel } = build({ offer: tiktokOffer });

      await service.mintForUser(generalRequest, userId);

      expect(provider.mintTrackingLink).toHaveBeenCalledWith({
        userId,
        offerId: 5005,
        merchantId: 103851,
        targetUrl: shopNowUrl,
      });
      // The fixture returns the field whatever is selected, so assert the read
      // asks for it: without this the mint would never see a saved page.
      const select = offerModel.findOne.mock.results[0].value.select;
      expect(select).toHaveBeenCalledWith(
        expect.stringContaining('shop_now_url'),
      );
    });

    it('keeps the product the member picked', async () => {
      const { service, provider } = build({ offer: tiktokOffer });

      await service.mintForUser(
        {
          ...generalRequest,
          deeplink: 'https://shop.tiktok.com/view/product/1731337572969776994',
        },
        userId,
      );

      expect(provider.mintTrackingLink).toHaveBeenCalledWith(
        expect.objectContaining({
          targetUrl: 'https://shop.tiktok.com/view/product/1731337572969776994',
        }),
      );
    });

    it('also targets it for a no-code coupon, which asks for a general mint', async () => {
      const { service, provider } = build({ offer: tiktokOffer });

      await service.mintForUser(
        { ...generalRequest, deeplink: tiktokOffer.tracking_link },
        userId,
      );

      expect(provider.mintTrackingLink).toHaveBeenCalledWith(
        expect.objectContaining({ targetUrl: shopNowUrl }),
      );
    });

    it('keeps the network default when no Shop now page is set', async () => {
      const { service, provider } = build({
        offer: { ...tiktokOffer, shop_now_url: undefined },
      });

      await service.mintForUser(generalRequest, userId);

      expect(provider.mintTrackingLink).toHaveBeenCalledWith(
        expect.objectContaining({ targetUrl: undefined }),
      );
    });

    it('refuses a stored value that is not a safe web link instead of minting the default', async () => {
      const { service, provider } = build({
        offer: { ...tiktokOffer, shop_now_url: 'javascript:alert(1)' },
      });

      await expect(
        service.mintForUser(generalRequest, userId),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'SHOP_NOW_PAGE_REFUSED' },
      });
      expect(provider.mintTrackingLink).not.toHaveBeenCalled();
    });

    it('treats a blank stored value as no Shop now page', async () => {
      const { service, provider } = build({
        offer: { ...tiktokOffer, shop_now_url: '   ' },
      });

      await service.mintForUser(generalRequest, userId);

      expect(provider.mintTrackingLink).toHaveBeenCalledWith(
        expect.objectContaining({ targetUrl: undefined }),
      );
    });

    it('fails closed when the page is not on a reviewed merchant domain, and says it was the Shop now page', async () => {
      const { service, provider } = build({
        offer: {
          ...tiktokOffer,
          shop_now_url: 'https://elsewhere.example/view/product/1?uid=7',
        },
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      try {
        await expect(
          service.mintForUser(generalRequest, userId),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: 'SHOP_NOW_PAGE_REFUSED' },
        });
        expect(provider.mintTrackingLink).not.toHaveBeenCalled();
        const logged = warn.mock.calls
          .map((call) => String(call[0]))
          .join('\n');
        expect(logged).toContain('Shop now page');
        expect(logged).toContain('elsewhere.example');
        expect(logged).not.toContain('uid=7');
      } finally {
        warn.mockRestore();
      }
    });

    it('still refuses a product page on a campaign that failed device acceptance', async () => {
      const { service, provider } = build({
        offer: {
          offer_id: 5031,
          merchant_id: 103877,
          source: 'involve',
          preview_url: 'https://shopee.co.th',
          tracking_link: 'https://invol.co/c/5031',
          merchant_domains: ['shopee.co.th'],
          shop_now_url: 'https://shopee.co.th/product/12700335/43081183143',
        },
      });

      await expect(
        service.mintForUser(
          {
            source: 'involve',
            offer_id: 5031,
            merchant_id: 103877,
            deeplink: '',
          },
          userId,
        ),
      ).rejects.toMatchObject({
        response: { code: 'AFFILIATE_DESTINATION_UNVERIFIED' },
      });
      expect(provider.mintTrackingLink).not.toHaveBeenCalled();
    });

    it('status > polls the same Shop now destination the mint wrote', async () => {
      const lean = jest.fn().mockResolvedValue(tiktokOffer);
      const offerModel = {
        findOne: jest
          .fn()
          .mockReturnValue({ select: jest.fn().mockReturnValue({ lean }) }),
      };
      const provider = {
        isEnabled: jest.fn().mockReturnValue(true),
        mintTrackingLink: jest.fn(),
        isTrustedTrackingLink: jest.fn().mockReturnValue(true),
        readCachedTrackingLink: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://invl.us/member-link' }),
      };
      const service = new AffiliateTrackingService(
        offerModel as never,
        { providerFor: jest.fn().mockReturnValue(provider) } as never,
      );

      await expect(
        service.readMintStatus(generalRequest, userId),
      ).resolves.toEqual({
        status: 'ready',
        deeplink: 'https://invl.us/member-link',
      });
      expect(provider.readCachedTrackingLink).toHaveBeenCalledWith({
        userId,
        offerId: 5005,
        merchantId: 103851,
        targetUrl: shopNowUrl,
      });
    });
  });
});
