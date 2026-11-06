import {
  brandPageMedia,
  effectiveMainLinkId,
  highestRate,
  mediaFileView,
  orderProgrammes,
  partnerLabel,
  partnerRateFromMember,
  programmeState,
  programmeView,
  resolveBrandPageFeePercent,
  totalApproval,
  type ProgrammeView,
} from './brand-page.util';

function view(overrides: Partial<ProgrammeView>): ProgrammeView {
  return {
    offer_id: 'a',
    name: 'A',
    partner: 'Involve Asia',
    source: 'involve',
    state: 'live',
    highest_rate: null,
    max_cap: null,
    currency: 'THB',
    total_approval_days: 60,
    approval_is_default: true,
    tracking_days: 30,
    confirm_days: 30,
    flow_type: 'three_step',
    state_at: null,
    is_main: false,
    is_worldwide: false,
    countries: ['TH'],
    main_in: [],
    ...overrides,
  };
}

describe('programmeState', () => {
  it('given a switched-off programme > then it is inactive, even if the partner also hid it', () => {
    expect(
      programmeState({ disabled: true, partner_availability: 'unavailable' }),
    ).toBe('inactive');
  });

  it('given a rejected programme > then it is rejected', () => {
    expect(programmeState({ status: 'rejected' })).toBe('rejected');
  });

  it('given a programme waiting for review > then it is pending review', () => {
    expect(programmeState({ status: 'pending_review' })).toBe('pending_review');
  });

  it('given the partner marked it unavailable > then it is hidden by the partner', () => {
    expect(programmeState({ partner_availability: 'unavailable' })).toBe(
      'hidden_by_partner',
    );
  });

  it('given a legacy programme with no status > then it is live', () => {
    expect(programmeState({})).toBe('live');
  });

  it('given the partner does not allow cashback (KOL 5030, #2874) > then it is cashback not allowed, even with the Live switch on', () => {
    expect(programmeState({ cashback_allowed: false })).toBe(
      'cashback_not_allowed',
    );
  });

  it('given a switched-off programme the partner does not allow cashback on > then the partner terms show first', () => {
    expect(programmeState({ disabled: true, cashback_allowed: false })).toBe(
      'cashback_not_allowed',
    );
  });

  it.each([
    ['allowed', { cashback_allowed: true }],
    ['not set', {}],
  ])('given cashback %s > then it is live', (_label, offer) => {
    expect(programmeState(offer)).toBe('live');
  });
});

describe('partnerLabel', () => {
  it.each([
    ['involve', 'Involve Asia'],
    ['accesstrade', 'AccessTrade'],
    ['optimise', 'Optimise'],
    ['impact', 'Impact'],
    ['manual', 'Manual link'],
  ])('given source %s > then the admin sees %s', (source, label) => {
    expect(partnerLabel(source)).toBe(label);
  });

  it('given no source > then the admin sees Manual link', () => {
    expect(partnerLabel(undefined)).toBe('Manual link');
  });
});

describe('highestRate', () => {
  it('given a Max % on the programme > then that is the highest rate', () => {
    expect(highestRate({ commission_store: 0.29 })).toBe(0.29);
  });

  it.each([0, -1, Number.NaN, undefined])(
    'given %s > then there is no rate',
    (value) => {
      expect(highestRate({ commission_store: value })).toBeNull();
    },
  );
});

describe('totalApproval', () => {
  it('given partner validation and payment terms > then they add up', () => {
    expect(totalApproval({ validation_terms: 60, payment_terms: 45 })).toEqual({
      days: 105,
      isDefault: false,
    });
  });

  it('given no terms from the partner > then the 30 + 30 default is flagged', () => {
    expect(totalApproval({})).toEqual({ days: 60, isDefault: true });
  });

  it('given a two-step flow > then only the combined confirm window counts', () => {
    expect(
      totalApproval({
        validation_terms: 60,
        payment_terms: 45,
        flow_type: 'two_step',
      }),
    ).toEqual({ days: 45, isDefault: false });
  });
});

describe('programmeView', () => {
  it('given an offer > then the programme is named by its partner programme name, not the shared display name', () => {
    const result = programmeView({
      _id: 'x1',
      offer_name: 'Shopee TH (KOL) - CPS',
      offer_name_display: 'Shopee',
      source: 'involve',
      commission_store: 18.13,
      validation_terms: 60,
      payment_terms: 45,
    });

    expect(result).toEqual({
      offer_id: 'x1',
      name: 'Shopee TH (KOL) - CPS',
      partner: 'Involve Asia',
      source: 'involve',
      state: 'live',
      highest_rate: 18.13,
      max_cap: null,
      currency: 'THB',
      total_approval_days: 105,
      approval_is_default: false,
      tracking_days: 60,
      confirm_days: 45,
      flow_type: 'three_step',
      state_at: null,
      is_main: false,
      is_worldwide: false,
      countries: [],
      main_in: [],
      // #4537: no "Partner allows cashback" answer yet, taps working.
      cashback_answered: false,
      taps_failing: false,
    });
  });

  it('given caps whose currency the API recorded > then the cap line reads in it, not the program currency (#5438 N7)', () => {
    expect(
      programmeView({
        _id: 'x5438',
        currency: 'USD',
        cap_currency: 'THB',
      } as never),
    ).toMatchObject({ currency: 'THB' });
    expect(
      programmeView({ _id: 'x5439', currency: 'VND' } as never),
    ).toMatchObject({ currency: 'VND' });
  });

  it('given an answer to "Partner allows cashback" and failing taps > then the programme says both (#4537)', () => {
    expect(
      programmeView({
        _id: 'x2',
        cashback_allowed: true,
        consecutive_mint_failures: 10,
      }),
    ).toMatchObject({ cashback_answered: true, taps_failing: true });
    expect(
      programmeView({
        _id: 'x3',
        cashback_allowed: false,
        consecutive_mint_failures: 9,
      }),
    ).toMatchObject({ cashback_answered: true, taps_failing: false });
  });

  it('given failing taps whose circuit cooldown has passed > then taps count as working again, so a Primary is not skipped for good (#4537 review)', () => {
    const now = new Date('2026-11-02T12:00:00.000Z');
    const failing = {
      _id: 'x4',
      cashback_allowed: true,
      consecutive_mint_failures: 14,
    };
    // Last failure 5h59m ago: the circuit is still open.
    expect(
      programmeView(
        {
          ...failing,
          mint_circuit_last_failure_at: new Date('2026-11-02T06:01:00.000Z'),
        },
        now,
      ).taps_failing,
    ).toBe(true);
    // Six hours on, the circuit lets a trial tap through: it serves again.
    expect(
      programmeView(
        {
          ...failing,
          mint_circuit_last_failure_at: new Date('2026-11-02T06:00:00.000Z'),
        },
        now,
      ).taps_failing,
    ).toBe(false);
    expect(
      programmeView(
        { ...failing, mint_circuit_last_failure_at: '2026-01-01T00:00:00Z' },
        now,
      ).taps_failing,
    ).toBe(false);
  });

  it('given a max cap and currency > then both sit on the programme (#3980)', () => {
    expect(
      programmeView({
        _id: 'capped',
        max_cap: 500,
        currency: 'THB',
        commission_store: 15,
      }),
    ).toMatchObject({ max_cap: 500, currency: 'THB' });
    expect(
      programmeView({ _id: 'none', max_cap: 0, commission_store: 1 }),
    ).toMatchObject({ max_cap: null });
  });

  it('given Waiting for review > then Applied uses the day the programme first appeared (#3980)', () => {
    expect(
      programmeView({
        _id: 'wait',
        status: 'pending_review',
        createdAt: new Date('2026-10-12T08:00:00.000Z'),
      }).state_at,
    ).toBe('2026-10-12T08:00:00.000Z');
  });

  it('given Paused > then Since uses partner_hidden_at (#3980)', () => {
    expect(
      programmeView({
        _id: 'paused',
        partner_availability: 'unavailable',
        partner_hidden_at: new Date('2026-10-08T12:00:00.000Z'),
      }).state_at,
    ).toBe('2026-10-08T12:00:00.000Z');
  });

  it('given a live programme > then there is no Applied or Since date (#3980)', () => {
    expect(
      programmeView({
        _id: 'live',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        partner_hidden_at: new Date('2026-02-01T00:00:00.000Z'),
      }).state_at,
    ).toBeNull();
  });
});

describe('partnerRateFromMember (#3980)', () => {
  it('given 15% member at 30% fee > then the partner pays 21.43%', () => {
    expect(partnerRateFromMember(15, 30)).toBe(21.43);
    expect(resolveBrandPageFeePercent(null)).toBe(30);
    expect(resolveBrandPageFeePercent(20)).toBe(20);
  });
});

describe('mediaFileView (#3980)', () => {
  it('given a stored asset > then name and upload day show; missing pixels stay null', () => {
    expect(
      mediaFileView({
        url: 'https://media.gogocash.co/brands/shopee-th-square.webp',
        original_name: 'shopee-th-square.webp',
        uploaded_at: new Date('2026-10-22T00:00:00.000Z'),
        width: 1024,
        height: 1024,
        size_bytes: 25_600,
      }),
    ).toEqual({
      name: 'shopee-th-square.webp',
      uploaded_at: '2026-10-22T00:00:00.000Z',
      width: 1024,
      height: 1024,
      size_bytes: 25_600,
    });
    expect(
      mediaFileView({
        url: 'https://media.gogocash.co/brands/old.png',
        original_name: 'old.png',
        uploaded_at: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ).toEqual({
      name: 'old.png',
      uploaded_at: '2026-01-01T00:00:00.000Z',
      width: null,
      height: null,
      size_bytes: null,
    });
  });
});

describe('programmeView > countries', () => {
  it('given country codes > then the link works in those countries', () => {
    expect(
      programmeView({ _id: 'e', countries_iso: ['TH', 'MY', 'SG'] } as never)
        .countries,
    ).toEqual(['MY', 'SG', 'TH']);
  });

  it('given only a country name > then it is read as its code', () => {
    expect(
      programmeView({ _id: 'l', countries: 'Thailand' } as never).countries,
    ).toEqual(['TH']);
  });

  it('given a worldwide link > then it is worldwide and has no country list', () => {
    const result = programmeView({
      _id: 't',
      is_global: true,
      countries_iso: ['INTERNATIONAL'],
    } as never);

    expect(result.is_worldwide).toBe(true);
    expect(result.countries).toEqual([]);
  });
});

describe('effectiveMainLinkId', () => {
  const live1 = view({ offer_id: 'l1' });
  const live2 = view({ offer_id: 'l2' });
  const off = view({ offer_id: 'o1', state: 'inactive' });

  it('given a stored main link that is live > then it is the main link', () => {
    expect(effectiveMainLinkId([live1, live2], 'l2')).toBe('l2');
  });

  it('given the stored main link was switched off and two others are live > then there is no main link', () => {
    expect(effectiveMainLinkId([off, live1, live2], 'o1')).toBeNull();
  });

  it('given no stored main link and only one live programme > then that one is the main link', () => {
    expect(effectiveMainLinkId([off, live1], null)).toBe('l1');
  });

  it('given no stored main link and two live programmes > then admin has to choose', () => {
    expect(effectiveMainLinkId([live1, live2], null)).toBeNull();
  });

  it('given a stored main link from another country > then it is ignored', () => {
    expect(effectiveMainLinkId([live1], 'elsewhere')).toBe('l1');
  });

  it('given no pick for this country but one on the All tab > then the All pick is the main link', () => {
    expect(effectiveMainLinkId([live1, live2], null, 'l2')).toBe('l2');
  });

  it('given a pick for this country and another on the All tab > then the country pick wins', () => {
    expect(effectiveMainLinkId([live1, live2], 'l1', 'l2')).toBe('l1');
  });

  it('given the All pick does not work in this country > then the country falls back to its only live link', () => {
    expect(effectiveMainLinkId([live1], null, 'elsewhere')).toBe('l1');
  });

  describe('a link the partner does not allow cashback on (#2879)', () => {
    const kol = programmeView({
      _id: 'kol',
      countries_iso: ['TH'],
      commission_store: 18.13,
      cashback_allowed: false,
    });
    const cps = programmeView({
      _id: 'cps',
      countries_iso: ['TH'],
      commission_store: 0.29,
    });

    it('given it is the stored pick > then it is skipped for the live link', () => {
      expect(effectiveMainLinkId([kol, cps], 'kol')).toBe('cps');
    });

    it('given it is the only link not switched off > then there is no main link', () => {
      expect(effectiveMainLinkId([kol, off], null)).toBeNull();
    });
  });
});

describe('orderProgrammes', () => {
  it('given a main link > then it is first, live next, then inactive, then the rest', () => {
    const ordered = orderProgrammes(
      [
        view({ offer_id: 'hidden', name: 'A', state: 'hidden_by_partner' }),
        view({ offer_id: 'off', name: 'B', state: 'inactive' }),
        view({ offer_id: 'live-z', name: 'Z' }),
        view({ offer_id: 'live-c', name: 'C' }),
        view({ offer_id: 'main', name: 'Y' }),
      ],
      'main',
    );

    expect(ordered.map((p) => p.offer_id)).toEqual([
      'main',
      'live-c',
      'live-z',
      'off',
      'hidden',
    ]);
    expect(ordered[0].is_main).toBe(true);
    expect(ordered.filter((p) => p.is_main)).toHaveLength(1);
  });

  it('given a link the partner does not allow cashback on > then it sits with the partner-side rest, after switched-off links', () => {
    const ordered = orderProgrammes(
      [
        view({ offer_id: 'kol', name: 'A', state: 'cashback_not_allowed' }),
        view({ offer_id: 'off', name: 'B', state: 'inactive' }),
        view({ offer_id: 'live', name: 'C' }),
      ],
      null,
    );

    expect(ordered.map((p) => p.offer_id)).toEqual(['live', 'off', 'kol']);
  });

  it('given a live worldwide link > then it comes right after the main link, before the other live links', () => {
    const ordered = orderProgrammes(
      [
        view({ offer_id: 'live-a', name: 'A' }),
        view({ offer_id: 'ww', name: 'W', is_worldwide: true }),
        view({ offer_id: 'main', name: 'Z' }),
      ],
      'main',
    );

    expect(ordered.map((p) => p.offer_id)).toEqual(['main', 'ww', 'live-a']);
  });
});

describe('brandPageMedia', () => {
  it('given a brand without its own images and a link hosted by a partner > then nothing shows, as the app shows nothing', () => {
    expect(
      brandPageMedia(
        {},
        {
          logo_desktop: 'https://cdn.partner.example/x.png',
          banner: 'https://cdn.partner.example/cover.png',
        },
      ),
    ).toEqual({
      logo: '',
      cover: '',
      logo_is_brand: false,
      cover_is_brand: false,
      logo_file: null,
      cover_file: null,
    });
  });

  it('given a link whose logo is a copy of its cover > then no logo shows, as in the app', () => {
    const media = brandPageMedia(
      {},
      {
        logo_desktop: 'https://media.gogocash.co/c.jpg',
        banner: 'https://media.gogocash.co/c.jpg',
      },
    );

    expect(media.logo).toBe('');
    expect(media.cover).toBe('https://media.gogocash.co/c.jpg');
  });

  it("given the brand's own images > then they show first, marked as the brand's", () => {
    expect(
      brandPageMedia(
        {
          logo: 'https://media.gogocash.co/brand.png',
          banner: 'https://media.gogocash.co/brand-cover.webp',
          logo_asset: {
            provider: 'r2',
            ownership: 'command-owned',
            url: 'https://media.gogocash.co/brand.png',
            original_name: 'brand.png',
            uploaded_at: new Date('2026-10-22T00:00:00.000Z'),
            width: 1024,
            height: 1024,
            size_bytes: 25_600,
          },
          banner_asset: {
            provider: 'r2',
            ownership: 'command-owned',
            url: 'https://media.gogocash.co/brand-cover.webp',
            original_name: 'brand-cover.webp',
            uploaded_at: new Date('2026-10-22T00:00:00.000Z'),
          },
        },
        {
          logo_desktop: 'https://media.gogocash.co/link.png',
          banner: 'https://media.gogocash.co/link-cover.webp',
        },
      ),
    ).toEqual({
      logo: 'https://media.gogocash.co/brand.png',
      cover: 'https://media.gogocash.co/brand-cover.webp',
      logo_is_brand: true,
      cover_is_brand: true,
      logo_file: {
        name: 'brand.png',
        uploaded_at: '2026-10-22T00:00:00.000Z',
        width: 1024,
        height: 1024,
        size_bytes: 25_600,
      },
      cover_file: {
        name: 'brand-cover.webp',
        uploaded_at: '2026-10-22T00:00:00.000Z',
        width: null,
        height: null,
        size_bytes: null,
      },
    });
  });
});
