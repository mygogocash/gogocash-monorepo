import {
  APP_CHROME_LAUNCH_SEED,
  APP_CHROME_SLOTS,
  COMPILED_DEFAULT_APP_CHROME,
  COMPILED_DEFAULT_BOTTOM_NAV_4,
  COMPILED_DEFAULT_CUSTOMER_SHELL,
  COMPILED_DEFAULT_MOBILE_DENSITY,
  COMPILED_DEFAULT_ONBOARDING,
  COMPILED_DEFAULT_WELCOME_V2,
  CUSTOMER_SHELLS,
  QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE,
  isBottomNav4Destination,
  isCustomerShell,
  isKnownChromeDestination,
  profileQuestHistoryVisible,
  resolveAppChrome,
  resolveAppChromeMatrix,
  resolveBottomNav4,
  resolveEffectiveMobileNavDensity,
  violatesQuestTabRequiresQuestFeature,
} from '@gogocash/contracts';

const TH_DEFAULT = COMPILED_DEFAULT_APP_CHROME;

const LIVE_FEATURES = {
  golink: 'live' as const,
  quest: 'live' as const,
  gogopass: 'live' as const,
  gototrack: 'live' as const,
  referral: 'live' as const,
  credit_score: 'live' as const,
  missing_order: 'live' as const,
  spend: 'hidden' as const,
  compare: 'hidden' as const,
  onboarding: 'hidden' as const,
  welcome_v2: 'hidden' as const,
  chat: 'hidden' as const,
  support_chat: 'hidden' as const,
};

const NONE_BADGES = {
  golink: 'none' as const,
  quest: 'none' as const,
  gogopass: 'none' as const,
  gototrack: 'none' as const,
  referral: 'none' as const,
  credit_score: 'none' as const,
  missing_order: 'none' as const,
  spend: 'none' as const,
  compare: 'none' as const,
  onboarding: 'none' as const,
  welcome_v2: 'none' as const,
  chat: 'none' as const,
  support_chat: 'none' as const,
};

const VN_SEEDED = {
  bottom_nav_4: 'favorites' as const,
  features: LIVE_FEATURES,
  feature_badges: NONE_BADGES,
  desktop: { quest_pill: true },
  profile_quest_history: true,
  mobile: { density: 5 as const },
  customer: { shell: 'legacy' as const },
};

describe('resolveAppChrome', () => {
  it('uses the compiled Thailand app when nothing is recorded for an unseeded market', () => {
    expect(resolveAppChrome([], 'TH')).toEqual(TH_DEFAULT);
    expect(resolveAppChrome([], 'LA')).toEqual(TH_DEFAULT);
    expect(COMPILED_DEFAULT_BOTTOM_NAV_4).toBe('quest');
    expect(resolveAppChrome([], 'TH').features.spend).toBe('hidden');
  });

  it('keeps GoGoSpend hidden until a market records live', () => {
    expect(resolveAppChrome([], 'VN').features.spend).toBe('hidden');
    expect(
      resolveAppChrome(
        [{ market: 'TH', slot: 'feature.spend', destination: 'live' }],
        'TH',
      ).features.spend,
    ).toBe('live');
  });

  it('honours a live Beta badge and clears it when the feature is not live', () => {
    expect(
      resolveAppChrome(
        [
          {
            market: 'TH',
            slot: 'feature.spend',
            destination: 'live',
            badge: 'beta',
          },
        ],
        'TH',
      ).feature_badges.spend,
    ).toBe('beta');
    expect(
      resolveAppChrome(
        [
          {
            market: 'TH',
            slot: 'feature.spend',
            destination: 'hidden',
            badge: 'beta',
          },
        ],
        'TH',
      ).feature_badges.spend,
    ).toBe('none');
  });

  it('seeds VN/PH 4th tab as Favorites without turning GoGoQuest off', () => {
    expect(resolveAppChrome([], 'VN')).toEqual(VN_SEEDED);
    expect(resolveAppChrome([], 'PH')).toEqual(VN_SEEDED);
  });

  it('applies a recorded 4th-tab overlay for that market only', () => {
    const rows = [
      { market: 'VN', slot: 'bottom_nav_4', destination: 'favorites' },
    ];
    expect(resolveAppChrome(rows, 'VN').bottom_nav_4).toBe('favorites');
    expect(resolveAppChrome(rows, 'PH').bottom_nav_4).toBe('favorites');
    expect(resolveAppChrome(rows, 'TH')).toEqual(TH_DEFAULT);
  });

  it('keeps Profile history and the desktop pill on when Quest is on and the tab is Favorites', () => {
    const chrome = resolveAppChrome(
      [{ market: 'PH', slot: 'bottom_nav_4', destination: 'favorites' }],
      'PH',
    );
    expect(chrome.bottom_nav_4).toBe('favorites');
    expect(chrome.features.quest).toBe('live');
    expect(chrome.profile_quest_history).toBe(true);
    expect(chrome.desktop.quest_pill).toBe(true);
  });

  it('hides history and the desktop pill when GoGoQuest is off', () => {
    const chrome = resolveAppChrome(
      [{ market: 'PH', slot: 'feature.quest', destination: 'hidden' }],
      'PH',
    );
    expect(chrome.features.quest).toBe('hidden');
    expect(chrome.profile_quest_history).toBe(false);
    expect(chrome.desktop.quest_pill).toBe(false);
    expect(chrome.bottom_nav_4).toBe('favorites');
  });

  it('coerces a Quest tab to hidden when GoGoQuest is off (read path)', () => {
    const chrome = resolveAppChrome(
      [
        { market: 'TH', slot: 'bottom_nav_4', destination: 'quest' },
        { market: 'TH', slot: 'feature.quest', destination: 'hidden' },
      ],
      'TH',
    );
    expect(chrome.bottom_nav_4).toBe('hidden');
    expect(chrome.features.quest).toBe('hidden');
  });

  it('applies a GoGoLink overlay without changing the 4th tab', () => {
    const chrome = resolveAppChrome(
      [{ market: 'PH', slot: 'feature.golink', destination: 'coming_soon' }],
      'PH',
    );
    expect(chrome.features.golink).toBe('coming_soon');
    expect(chrome.bottom_nav_4).toBe('favorites');
  });

  it('defaults mobile density to 5 when the cell is absent', () => {
    expect(resolveAppChrome([], 'TH').mobile.density).toBe(
      COMPILED_DEFAULT_MOBILE_DENSITY,
    );
    expect(resolveAppChrome([], 'VN').mobile.density).toBe(5);
  });

  it('applies a recorded compact bar without changing the 4th tab or features', () => {
    const chrome = resolveAppChrome(
      [
        { market: 'PH', slot: 'bottom_nav_4', destination: 'favorites' },
        { market: 'PH', slot: 'mobile.density', destination: '3' },
      ],
      'PH',
    );
    expect(chrome.mobile.density).toBe(3);
    expect(chrome.bottom_nav_4).toBe('favorites');
    expect(chrome.features.quest).toBe('live');
    expect(chrome.profile_quest_history).toBe(true);
  });

  it('drops an unknown density rather than inventing a 4-tab bar', () => {
    expect(
      resolveAppChrome(
        [{ market: 'TH', slot: 'mobile.density', destination: '4' }],
        'TH',
      ).mobile.density,
    ).toBe(5);
  });

  it('does not inherit another market when the code is unknown or blank', () => {
    const rows = [
      { market: 'TH', slot: 'bottom_nav_4', destination: 'hidden' },
    ];
    expect(resolveAppChrome(rows, 'SG')).toEqual(TH_DEFAULT);
    expect(resolveAppChrome(rows, '')).toEqual(TH_DEFAULT);
    expect(resolveAppChrome(rows, undefined)).toEqual(TH_DEFAULT);
  });

  it('trims and uppercases a known market code', () => {
    expect(
      resolveAppChrome(
        [{ market: 'PH', slot: 'bottom_nav_4', destination: 'quest' }],
        ' ph ',
      ).bottom_nav_4,
    ).toBe('quest');
  });

  it('drops unknown slots and destinations rather than surfacing them', () => {
    expect(
      resolveAppChrome(
        [
          { market: 'LA', slot: 'home', destination: 'quest' },
          { market: 'LA', slot: 'bottom_nav_4', destination: 'wallet' },
        ],
        'LA',
      ),
    ).toEqual(TH_DEFAULT);
  });

  it('last recorded matching row wins when duplicates exist', () => {
    expect(
      resolveAppChrome(
        [
          { market: 'VN', slot: 'bottom_nav_4', destination: 'quest' },
          { market: 'VN', slot: 'bottom_nav_4', destination: 'favorites' },
        ],
        'VN',
      ).bottom_nav_4,
    ).toBe('favorites');
  });

  it('applies a recorded GoGoPass overlay without changing the 4th tab', () => {
    const chrome = resolveAppChrome(
      [{ market: 'VN', slot: 'feature.gogopass', destination: 'hidden' }],
      'VN',
    );
    expect(chrome.features.gogopass).toBe('hidden');
    expect(chrome.features.quest).toBe('live');
    expect(chrome.bottom_nav_4).toBe('favorites');
  });

  it('drops an unknown live-feature destination rather than hiding the product', () => {
    expect(
      resolveAppChrome(
        [{ market: 'TH', slot: 'feature.gototrack', destination: 'beta' }],
        'TH',
      ).features.gototrack,
    ).toBe('live');
  });
});

describe('resolveAppChromeMatrix', () => {
  it('resolves every known market, applying overlays only where recorded', () => {
    const matrix = resolveAppChromeMatrix([
      { market: 'VN', slot: 'bottom_nav_4', destination: 'favorites' },
      { market: 'PH', slot: 'feature.quest', destination: 'hidden' },
    ]);
    expect(Object.keys(matrix).sort()).toEqual(['LA', 'PH', 'TH', 'VN']);
    expect(matrix.TH).toEqual(TH_DEFAULT);
    expect(matrix.VN.bottom_nav_4).toBe('favorites');
    expect(matrix.PH.features.quest).toBe('hidden');
    expect(matrix.PH.desktop.quest_pill).toBe(false);
  });
});

describe('rails', () => {
  it('history follows the Quest feature, not the 4th tab', () => {
    expect(profileQuestHistoryVisible('live')).toBe(true);
    expect(profileQuestHistoryVisible('hidden')).toBe(false);
  });

  it('names the Quest-tab rail', () => {
    expect(violatesQuestTabRequiresQuestFeature('quest', 'hidden')).toBe(true);
    expect(violatesQuestTabRequiresQuestFeature('quest', 'live')).toBe(false);
    expect(violatesQuestTabRequiresQuestFeature('favorites', 'hidden')).toBe(
      false,
    );
    expect(QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE).toMatch(
      /GoGoQuest is off/,
    );
  });
});

describe('resolveEffectiveMobileNavDensity', () => {
  it('lets a member compact a 5-tab country default', () => {
    expect(resolveEffectiveMobileNavDensity(5, 3)).toBe(3);
    expect(resolveEffectiveMobileNavDensity(5, '3')).toBe(3);
  });

  it('lets a member expand a 3-tab country default', () => {
    expect(resolveEffectiveMobileNavDensity(3, 5)).toBe(5);
  });

  it('follows the country when the override is country, absent, or garbage', () => {
    expect(resolveEffectiveMobileNavDensity(3, 'country')).toBe(3);
    expect(resolveEffectiveMobileNavDensity(5, undefined)).toBe(5);
    expect(resolveEffectiveMobileNavDensity(3, '4')).toBe(3);
  });
});

describe('resolveBottomNav4', () => {
  it('keeps a known destination and defaults anything else to Quest', () => {
    expect(resolveBottomNav4('favorites')).toBe('favorites');
    expect(resolveBottomNav4('hidden')).toBe('hidden');
    expect(resolveBottomNav4('quest')).toBe('quest');
    expect(resolveBottomNav4('wallet')).toBe('quest');
  });

  it('does not treat an arbitrary string as a destination', () => {
    expect(isBottomNav4Destination('quest')).toBe(true);
    expect(isBottomNav4Destination('gogopass')).toBe(false);
  });
});

describe('APP_CHROME_LAUNCH_SEED', () => {
  it('seeds VN and PH as Favorites, and does not seed TH or LA', () => {
    expect(APP_CHROME_LAUNCH_SEED).toEqual({
      VN: 'favorites',
      PH: 'favorites',
    });
  });
});

describe('first-launch onboarding slot', () => {
  /*
   * Every other chrome feature defaults live: a missing answer must never make
   * the bottom bar worse than a build with no network. The intro inverts that
   * — an offline device has nothing to introduce, and showing it anyway burns
   * a one-shot screen that marks itself seen on dismiss. So absent rows mean
   * Off, and the admin panel is the only thing that turns a market on.
   */
  it('given no recorded row > then every market resolves Off', () => {
    expect(COMPILED_DEFAULT_ONBOARDING).toBe('hidden');
    for (const market of ['TH', 'VN', 'PH']) {
      expect(resolveAppChrome([], market).features.onboarding).toBe('hidden');
    }
  });

  it('given a superadmin turned it on > then that market alone resolves live', () => {
    const rows = [
      { market: 'TH', slot: 'feature.onboarding', destination: 'live' },
    ];
    expect(resolveAppChrome(rows, 'TH').features.onboarding).toBe('live');
    expect(resolveAppChrome(rows, 'VN').features.onboarding).toBe('hidden');
  });

  it('accepts only the binary states, so a stray golink value cannot leak in', () => {
    expect(isKnownChromeDestination('feature.onboarding', 'live')).toBe(true);
    expect(isKnownChromeDestination('feature.onboarding', 'hidden')).toBe(true);
    expect(isKnownChromeDestination('feature.onboarding', 'coming_soon')).toBe(
      false,
    );
  });

  it('is a declared slot, so the admin PATCH can persist it', () => {
    expect(APP_CHROME_SLOTS).toContain('feature.onboarding');
  });
});

describe('Welcome 2.0 slot', () => {
  /*
   * Gates the whole Welcome & Get started brief (slides, merged auth copy,
   * "You're in", guest Home cards, push pre-prompt). Same fail-closed doctrine
   * as first-launch onboarding: an absent row is Off, so nothing ships until a
   * superadmin turns a market on.
   */
  it('given no recorded row > then every market resolves Off', () => {
    expect(COMPILED_DEFAULT_WELCOME_V2).toBe('hidden');
    expect(COMPILED_DEFAULT_APP_CHROME.features.welcome_v2).toBe('hidden');
    for (const market of ['TH', 'VN', 'PH', 'LA']) {
      expect(resolveAppChrome([], market).features.welcome_v2).toBe('hidden');
    }
    expect(resolveAppChrome([], 'SG').features.welcome_v2).toBe('hidden');
  });

  it('given TH turned on > then TH alone resolves live and onboarding is untouched', () => {
    const rows = [
      { market: 'TH', slot: 'feature.welcome_v2', destination: 'live' },
    ];
    expect(resolveAppChrome(rows, 'TH').features.welcome_v2).toBe('live');
    expect(resolveAppChrome(rows, 'TH').features.onboarding).toBe('hidden');
    expect(resolveAppChrome(rows, 'VN').features.welcome_v2).toBe('hidden');
  });

  it('given a garbage destination > then stays Off rather than inheriting live', () => {
    expect(
      resolveAppChrome(
        [{ market: 'TH', slot: 'feature.welcome_v2', destination: 'beta' }],
        'TH',
      ).features.welcome_v2,
    ).toBe('hidden');
  });

  it('accepts only the binary states', () => {
    expect(isKnownChromeDestination('feature.welcome_v2', 'live')).toBe(true);
    expect(isKnownChromeDestination('feature.welcome_v2', 'hidden')).toBe(true);
    expect(isKnownChromeDestination('feature.welcome_v2', 'coming_soon')).toBe(
      false,
    );
  });

  it('is a declared slot, so the admin PATCH can persist it', () => {
    expect(APP_CHROME_SLOTS).toContain('feature.welcome_v2');
  });
});

describe('customer shell slot', () => {
  /*
   * The consent-independent answer to "which shell does launch 1 draw". The
   * PostHog flag cannot answer before consent, so the market row decides and
   * an absent or unreadable row keeps today's legacy shell.
   */
  it('given no recorded row > then every market resolves legacy', () => {
    expect(CUSTOMER_SHELLS).toEqual(['legacy', 'v2']);
    expect(COMPILED_DEFAULT_CUSTOMER_SHELL).toBe('legacy');
    expect(COMPILED_DEFAULT_APP_CHROME.customer.shell).toBe('legacy');
    for (const market of ['TH', 'VN', 'PH', 'LA']) {
      expect(resolveAppChrome([], market).customer.shell).toBe('legacy');
    }
  });

  it('given TH set to v2 > then TH alone resolves v2 and the bar is untouched', () => {
    const rows = [{ market: 'TH', slot: 'customer.shell', destination: 'v2' }];
    const th = resolveAppChrome(rows, 'TH');
    expect(th.customer.shell).toBe('v2');
    expect(th.bottom_nav_4).toBe('quest');
    expect(th.features).toEqual(TH_DEFAULT.features);
    expect(resolveAppChrome(rows, 'VN').customer.shell).toBe('legacy');
    expect(resolveAppChrome(rows, 'SG').customer.shell).toBe('legacy');
  });

  it('given an unknown shell > then falls back to legacy, never a guess', () => {
    for (const destination of ['v3', 'V2', '', 'live']) {
      expect(
        resolveAppChrome(
          [{ market: 'TH', slot: 'customer.shell', destination }],
          'TH',
        ).customer.shell,
      ).toBe('legacy');
    }
  });

  it('accepts only legacy or v2', () => {
    expect(isCustomerShell('legacy')).toBe(true);
    expect(isCustomerShell('v2')).toBe(true);
    expect(isCustomerShell('live')).toBe(false);
    expect(isKnownChromeDestination('customer.shell', 'v2')).toBe(true);
    expect(isKnownChromeDestination('customer.shell', 'legacy')).toBe(true);
    expect(isKnownChromeDestination('customer.shell', 'hidden')).toBe(false);
  });

  it('is a declared slot, so the admin PATCH can persist it', () => {
    expect(APP_CHROME_SLOTS).toContain('customer.shell');
  });
});

describe('in-app chat slots (feature.chat / feature.support_chat)', () => {
  /*
   * In-app support chat plan D-16: a per-market runtime hide for the Activity
   * tab's Messages segment and the support thread, with no rebuild. Absent
   * rows mean Off, like onboarding: a market turns chat on only once the build
   * and the API flags are ready.
   */
  it('given no recorded row > then every market resolves both Off', () => {
    for (const market of ['TH', 'VN', 'PH', 'LA']) {
      const chrome = resolveAppChrome([], market);
      expect(chrome.features.chat).toBe('hidden');
      expect(chrome.features.support_chat).toBe('hidden');
      expect(chrome.feature_badges.chat).toBe('none');
    }
  });

  it('given TH turned updates on > then only TH chat is live and support stays Off', () => {
    const rows = [{ market: 'TH', slot: 'feature.chat', destination: 'live' }];
    expect(resolveAppChrome(rows, 'TH').features.chat).toBe('live');
    expect(resolveAppChrome(rows, 'TH').features.support_chat).toBe('hidden');
    expect(resolveAppChrome(rows, 'VN').features.chat).toBe('hidden');
  });

  it('accepts only the binary states', () => {
    for (const slot of ['feature.chat', 'feature.support_chat']) {
      expect(isKnownChromeDestination(slot, 'live')).toBe(true);
      expect(isKnownChromeDestination(slot, 'hidden')).toBe(true);
      expect(isKnownChromeDestination(slot, 'coming_soon')).toBe(false);
    }
  });

  it('are declared slots, so the admin PATCH can persist them', () => {
    expect(APP_CHROME_SLOTS).toContain('feature.chat');
    expect(APP_CHROME_SLOTS).toContain('feature.support_chat');
  });
});
