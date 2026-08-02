import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_TIMEZONE,
  MAX_APP_OPEN_POPUPS,
  bangkokCalendarDay,
  getAppOpenPopupUiStatus,
  hasAppOpenPopupArtwork,
  isAppOpenPopupActive,
  isAppOpenPopupCustomerVisible,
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
