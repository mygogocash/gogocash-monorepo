import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_PLATFORMS,
  APP_OPEN_POPUP_TIMEZONE,
  MAX_APP_OPEN_POPUPS,
  bangkokCalendarDay,
  calendarDayIn,
  getAppOpenPopupUiStatus,
  hasAppOpenPopupArtwork,
  isAppOpenPopupActive,
  isAppOpenPopupCustomerVisible,
  isAppOpenPopupPlatform,
  normalizeAppOpenPopupPlatforms,
  popupUtcOffsetMinutes,
  selectActiveAppOpenPopups,
  type AppOpenPopup,
} from './app-open-popup.contract';

function popup(overrides: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: 'p1',
    order: 1,
    imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    imageMobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: '',
    duration: '5',
    startDate: '',
    endForever: true,
    endDate: '',
    enabled: true,
    platforms: ['web', 'ios', 'android'],
    ...overrides,
  };
}

/** 2026-07-26T16:00:00Z === 2026-07-26 23:00 in Asia/Bangkok (UTC+7). */
const BKK_2026_07_26_2300 = new Date('2026-07-26T16:00:00.000Z');
/** 2026-07-26T17:00:00Z === 2026-07-27 00:00 in Asia/Bangkok. */
const BKK_2026_07_27_0000 = new Date('2026-07-26T17:00:00.000Z');

describe('app-open-popup contract constants', () => {
  it('caps the popup set at three and pins the duration enum', () => {
    expect(MAX_APP_OPEN_POPUPS).toBe(3);
    expect([...APP_OPEN_POPUP_DURATIONS]).toEqual(['3', '5', 'until_close']);
    expect(APP_OPEN_POPUP_TIMEZONE).toBe('Asia/Bangkok');
  });
});

describe('calendarDayIn', () => {
  it('TIMEZONE BOUNDARY: 16:00Z is still the 26th in Bangkok and already the 27th in Manila', () => {
    // 2026-07-26T16:00Z = 23:00 Bangkok (UTC+7) = 00:00 Manila (UTC+8).
    expect(calendarDayIn(BKK_2026_07_26_2300, 'Asia/Bangkok')).toBe(
      '2026-07-26',
    );
    expect(calendarDayIn(BKK_2026_07_26_2300, 'Asia/Manila')).toBe(
      '2026-07-27',
    );
    expect(calendarDayIn(BKK_2026_07_26_2300, 'Asia/Ho_Chi_Minh')).toBe(
      '2026-07-26',
    );
  });

  it('unknown IANA names fail closed to Bangkok rather than throwing', () => {
    expect(calendarDayIn(BKK_2026_07_26_2300, 'Mars/Phobos')).toBe(
      calendarDayIn(BKK_2026_07_26_2300, 'Asia/Bangkok'),
    );
    expect(popupUtcOffsetMinutes('Asia/Manila')).toBe(480);
    expect(popupUtcOffsetMinutes('Asia/Yangon')).toBe(390);
    expect(popupUtcOffsetMinutes('not-a-zone')).toBe(420);
  });
});

describe('bangkokCalendarDay', () => {
  it('resolves the Bangkok calendar day, not the UTC one', () => {
    // Same instant, two different calendar days. UTC says the 26th, Bangkok
    // says the 27th — the customer is what we schedule against.
    expect(bangkokCalendarDay(BKK_2026_07_27_0000)).toBe('2026-07-27');
    expect(BKK_2026_07_27_0000.toISOString().slice(0, 10)).toBe('2026-07-26');
  });

  it('keeps the day stable at 23:00 Bangkok', () => {
    expect(bangkokCalendarDay(BKK_2026_07_26_2300)).toBe('2026-07-26');
  });
});

describe('isAppOpenPopupActive', () => {
  it('is active with no fixed start and endForever', () => {
    expect(isAppOpenPopupActive(popup(), BKK_2026_07_26_2300)).toBe(true);
  });

  it('is inactive when disabled, whatever the window says', () => {
    expect(
      isAppOpenPopupActive(popup({ enabled: false }), BKK_2026_07_26_2300),
    ).toBe(false);
  });

  it('is active on the inclusive start day', () => {
    expect(
      isAppOpenPopupActive(
        popup({ startDate: '2026-07-26' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe(true);
  });

  it('is inactive the Bangkok day before the start day', () => {
    // 2026-07-25 23:00 Bangkok.
    const eveOfStart = new Date('2026-07-25T16:00:00.000Z');
    expect(
      isAppOpenPopupActive(popup({ startDate: '2026-07-26' }), eveOfStart),
    ).toBe(false);
  });

  it('TIMEZONE BOUNDARY: a popup ending today is still active at 23:00 Bangkok', () => {
    // The whole point of the Bangkok decision. At 16:00Z the UTC day is also
    // the 26th, so this alone would not distinguish the two — the next case does.
    expect(
      isAppOpenPopupActive(
        popup({ endForever: false, endDate: '2026-07-26' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe(true);
  });

  it('TIMEZONE BOUNDARY: expires at Bangkok midnight, not UTC midnight', () => {
    // 17:00Z is still 2026-07-26 in UTC but already 2026-07-27 in Bangkok.
    // A UTC implementation would wrongly keep this popup alive for 7 more hours.
    expect(
      isAppOpenPopupActive(
        popup({ endForever: false, endDate: '2026-07-26' }),
        BKK_2026_07_27_0000,
      ),
    ).toBe(false);
  });

  it('TIMEZONE BOUNDARY: starts at Bangkok midnight, not UTC midnight', () => {
    // Mirror case: a popup starting on the 27th must already be live for a
    // Bangkok user at 00:00 local, even though UTC still reads the 26th.
    expect(
      isAppOpenPopupActive(
        popup({ startDate: '2026-07-27' }),
        BKK_2026_07_27_0000,
      ),
    ).toBe(true);
  });

  it('TIMEZONE BOUNDARY: a PH popup ending the 26th is already ended at 16:00Z', () => {
    // Manila is one hour ahead of Bangkok. The same instant that is still
    // the 26th in Bangkok is midnight on the 27th in Manila.
    const ending = popup({ endForever: false, endDate: '2026-07-26' });
    expect(
      isAppOpenPopupActive(ending, BKK_2026_07_26_2300, 'Asia/Bangkok'),
    ).toBe(true);
    expect(
      isAppOpenPopupActive(ending, BKK_2026_07_26_2300, 'Asia/Manila'),
    ).toBe(false);
    expect(
      isAppOpenPopupActive(ending, BKK_2026_07_26_2300, 'Asia/Ho_Chi_Minh'),
    ).toBe(true);
  });

  it('ignores endDate entirely when endForever is true', () => {
    expect(
      isAppOpenPopupActive(
        popup({ endForever: true, endDate: '2020-01-01' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe(true);
  });

  it('is inactive when endForever is false and endDate is missing', () => {
    // An unbounded-but-not-forever popup is a config error; fail closed rather
    // than showing it to every customer indefinitely.
    expect(
      isAppOpenPopupActive(
        popup({ endForever: false, endDate: '' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe(false);
  });

  it('is inactive when the start day is malformed', () => {
    expect(
      isAppOpenPopupActive(
        popup({ startDate: '26/07/2026' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe(false);
  });
});

describe('hasAppOpenPopupArtwork / isAppOpenPopupCustomerVisible', () => {
  it('given empty images > then has no artwork and is not customer-visible', () => {
    const empty = popup({ imageDesktop: '', imageMobile: '' });
    expect(hasAppOpenPopupArtwork(empty)).toBe(false);
    expect(isAppOpenPopupActive(empty, BKK_2026_07_26_2300)).toBe(true);
    expect(isAppOpenPopupCustomerVisible(empty, BKK_2026_07_26_2300)).toBe(
      false,
    );
  });

  it('given desktop artwork only > then is customer-visible when schedule-active', () => {
    const oneSide = popup({
      imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a.webp',
      imageMobile: '',
    });
    expect(hasAppOpenPopupArtwork(oneSide)).toBe(true);
    expect(isAppOpenPopupCustomerVisible(oneSide, BKK_2026_07_26_2300)).toBe(
      true,
    );
  });
});

describe('getAppOpenPopupUiStatus', () => {
  it('given enabled without artwork > then Needs image, not Active', () => {
    expect(
      getAppOpenPopupUiStatus(
        popup({ imageDesktop: '', imageMobile: '' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe('Needs image');
  });

  it('given disabled > then Disabled even without artwork', () => {
    expect(
      getAppOpenPopupUiStatus(
        popup({ enabled: false, imageDesktop: '', imageMobile: '' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe('Disabled');
  });

  it('given artwork and a future start > then Scheduled', () => {
    expect(
      getAppOpenPopupUiStatus(
        popup({ startDate: '2026-08-01' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe('Scheduled');
  });

  it('given artwork and an ended window > then Ended', () => {
    expect(
      getAppOpenPopupUiStatus(
        popup({ endForever: false, endDate: '2026-07-25' }),
        BKK_2026_07_26_2300,
      ),
    ).toBe('Ended');
  });

  it('given artwork in the active window > then Active', () => {
    expect(getAppOpenPopupUiStatus(popup(), BKK_2026_07_26_2300)).toBe(
      'Active',
    );
  });
});

describe('selectActiveAppOpenPopups', () => {
  it('returns only customer-visible popups, ordered by order ascending', () => {
    const active = selectActiveAppOpenPopups(
      [
        popup({ id: 'c', order: 3 }),
        popup({ id: 'b', order: 2, enabled: false }),
        popup({ id: 'a', order: 1 }),
        popup({
          id: 'empty',
          order: 4,
          imageDesktop: '',
          imageMobile: '',
        }),
      ],
      BKK_2026_07_26_2300,
    );
    expect(active.map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('never returns more than the cap even if storage was over-filled', () => {
    const active = selectActiveAppOpenPopups(
      [1, 2, 3, 4, 5].map((n) => popup({ id: `p${n}`, order: n })),
      BKK_2026_07_26_2300,
    );
    expect(active).toHaveLength(MAX_APP_OPEN_POPUPS);
    expect(active.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });
});

// #5117: a web-only "download the app" popup reached the iOS app and App
// Review rejected iOS 1.0.12 under guideline 2.3.10. Each popup now names the
// platforms it may show on, and the public feed filters on the caller's.
describe('app-open popup platforms (#5117)', () => {
  it('pins the platform vocabulary to web, ios and android', () => {
    expect([...APP_OPEN_POPUP_PLATFORMS]).toEqual(['web', 'ios', 'android']);
    expect(isAppOpenPopupPlatform('ios')).toBe(true);
    for (const value of ['iOS', 'miniapp', 'desktop', '', null, undefined, 1]) {
      expect(isAppOpenPopupPlatform(value)).toBe(false);
    }
  });

  it('normalizeAppOpenPopupPlatforms > given no stored field > then every platform, so popups saved before #5117 keep showing everywhere', () => {
    expect(normalizeAppOpenPopupPlatforms(undefined)).toEqual([
      'web',
      'ios',
      'android',
    ]);
  });

  it('normalizeAppOpenPopupPlatforms > given a stored value that is not a list > then a known platform string is a one-item list and anything else shows nowhere', () => {
    // A hand-edited `"web"` means web, not every platform.
    expect(normalizeAppOpenPopupPlatforms('web')).toEqual(['web']);
    expect(normalizeAppOpenPopupPlatforms('ios')).toEqual(['ios']);
    // Only a missing field means every platform; other junk fails closed.
    for (const value of [null, '', 'desktop', 'iOS', 1, true, {}]) {
      expect(normalizeAppOpenPopupPlatforms(value)).toEqual([]);
    }
  });

  it('selectActiveAppOpenPopups > given a popup whose stored platforms is null > then no platform receives it', () => {
    const set = [
      popup({
        id: 'nulled',
        order: 1,
        platforms: null as unknown as AppOpenPopup['platforms'],
      }),
    ];
    for (const platform of APP_OPEN_POPUP_PLATFORMS) {
      expect(
        selectActiveAppOpenPopups(
          set,
          BKK_2026_07_26_2300,
          undefined,
          platform,
        ),
      ).toEqual([]);
    }
  });

  it('normalizeAppOpenPopupPlatforms > keeps each known platform once, in the fixed order, and drops anything else', () => {
    expect(
      normalizeAppOpenPopupPlatforms(['android', 'web', 'android', 'desktop']),
    ).toEqual(['web', 'android']);
    // A hand-edited list with nothing known left reaches no platform rather
    // than every platform: unknown data fails closed.
    expect(normalizeAppOpenPopupPlatforms(['desktop'])).toEqual([]);
  });

  it('selectActiveAppOpenPopups > given a platform > then only popups marked for it', () => {
    const set = [
      popup({ id: 'web-only', order: 1, platforms: ['web'] }),
      popup({ id: 'apps-only', order: 2, platforms: ['ios', 'android'] }),
      popup({ id: 'everywhere', order: 3 }),
    ];
    expect(
      selectActiveAppOpenPopups(set, BKK_2026_07_26_2300, undefined, 'ios').map(
        (p) => p.id,
      ),
    ).toEqual(['apps-only', 'everywhere']);
    expect(
      selectActiveAppOpenPopups(
        set,
        BKK_2026_07_26_2300,
        undefined,
        'android',
      ).map((p) => p.id),
    ).toEqual(['apps-only', 'everywhere']);
    expect(
      selectActiveAppOpenPopups(set, BKK_2026_07_26_2300, undefined, 'web').map(
        (p) => p.id,
      ),
    ).toEqual(['web-only', 'everywhere']);
  });

  it('selectActiveAppOpenPopups > given no platform > then every active popup, whatever its platforms', () => {
    const set = [
      popup({ id: 'web-only', order: 1, platforms: ['web'] }),
      popup({ id: 'ios-only', order: 2, platforms: ['ios'] }),
    ];
    expect(
      selectActiveAppOpenPopups(set, BKK_2026_07_26_2300).map((p) => p.id),
    ).toEqual(['web-only', 'ios-only']);
  });

  it('applies the cap after the platform filter, so a popup for another platform never takes a slot', () => {
    const set = [
      popup({ id: 'web-1', order: 1, platforms: ['web'] }),
      popup({ id: 'ios-1', order: 2 }),
      popup({ id: 'ios-2', order: 3 }),
      popup({ id: 'ios-3', order: 4 }),
    ];
    expect(
      selectActiveAppOpenPopups(set, BKK_2026_07_26_2300, undefined, 'ios').map(
        (p) => p.id,
      ),
    ).toEqual(['ios-1', 'ios-2', 'ios-3']);
  });
});
