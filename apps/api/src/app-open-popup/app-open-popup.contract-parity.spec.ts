// Guards the deliberate duplication between the API's runtime app-open-popup
// contract and the canonical @gogocash/contracts one that admin and the
// customer app compile directly. The API SWC runtime cannot load the
// source-consumed contracts package, so the active-window logic lives twice —
// this spec turns silent drift into a red build.
//
// Drift here is invisible at runtime: the public endpoint would filter with one
// rule while the app renders with another, so a popup could be served-but-hidden
// (silent no-op campaign) or hidden-but-rendered (an expired promo on screen).
import * as contracts from '../../../../packages/contracts/src/index';
import * as apiContract from './app-open-popup.contract';

type AnyPopup = apiContract.AppOpenPopup;

function popup(overrides: Partial<AnyPopup> = {}): AnyPopup {
  return {
    id: 'p1',
    order: 1,
    imageDesktop: '',
    imageMobile: '',
    link: '',
    duration: '5',
    startDate: '',
    endForever: true,
    endDate: '',
    enabled: true,
    ...overrides,
  };
}

describe('app-open-popup contract parity', () => {
  it('re-exports the popup contract from the contracts package barrel', () => {
    expect(typeof contracts.isAppOpenPopupActive).toBe('function');
    expect(typeof contracts.hasAppOpenPopupArtwork).toBe('function');
    expect(typeof contracts.isAppOpenPopupCustomerVisible).toBe('function');
    expect(typeof contracts.getAppOpenPopupUiStatus).toBe('function');
    expect(typeof contracts.selectActiveAppOpenPopups).toBe('function');
    expect(typeof contracts.bangkokCalendarDay).toBe('function');
    expect(contracts.MAX_APP_OPEN_POPUPS).toBe(apiContract.MAX_APP_OPEN_POPUPS);
    expect([...contracts.APP_OPEN_POPUP_DURATIONS]).toEqual([
      ...apiContract.APP_OPEN_POPUP_DURATIONS,
    ]);
    expect(contracts.APP_OPEN_POPUP_TIMEZONE).toBe(
      apiContract.APP_OPEN_POPUP_TIMEZONE,
    );
    expect(contracts.APP_OPEN_POPUP_UTC_OFFSET_MINUTES).toBe(
      apiContract.APP_OPEN_POPUP_UTC_OFFSET_MINUTES,
    );
  });

  it('agrees on the Bangkok calendar day across the UTC-midnight seam', () => {
    for (const iso of [
      '2026-07-26T16:00:00.000Z',
      '2026-07-26T16:59:59.999Z',
      '2026-07-26T17:00:00.000Z',
      '2026-12-31T17:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    ]) {
      const now = new Date(iso);
      expect(contracts.bangkokCalendarDay(now)).toBe(
        apiContract.bangkokCalendarDay(now),
      );
    }
  });

  it('agrees on activeness for every window shape', () => {
    const cases: Partial<AnyPopup>[] = [
      {},
      { enabled: false },
      { startDate: '2026-07-26' },
      { startDate: '2026-07-27' },
      { startDate: 'nonsense' },
      { endForever: false, endDate: '2026-07-26' },
      { endForever: false, endDate: '2026-07-25' },
      { endForever: false, endDate: '' },
      { endForever: true, endDate: '2020-01-01' },
    ];
    for (const iso of [
      '2026-07-26T16:00:00.000Z',
      '2026-07-26T17:00:00.000Z',
    ]) {
      const now = new Date(iso);
      for (const overrides of cases) {
        const subject = popup(overrides);
        expect(contracts.isAppOpenPopupActive(subject, now)).toBe(
          apiContract.isAppOpenPopupActive(subject, now),
        );
      }
    }
  });

  it('agrees on selection order and cap', () => {
    const now = new Date('2026-07-26T16:00:00.000Z');
    const art = {
      imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a.webp',
      imageMobile: 'https://cdn.gogocash.co/app-open-popups/b.webp',
    };
    const set = [
      popup({ id: 'c', order: 3, ...art }),
      popup({ id: 'b', order: 2, enabled: false, ...art }),
      popup({ id: 'a', order: 1, ...art }),
      popup({ id: 'd', order: 4, ...art }),
      popup({ id: 'e', order: 5, ...art }),
      popup({ id: 'empty', order: 6 }),
    ];
    expect(contracts.selectActiveAppOpenPopups(set, now)).toEqual(
      apiContract.selectActiveAppOpenPopups(set, now),
    );
  });

  it('agrees on customer-visibility and UI status', () => {
    const now = new Date('2026-07-26T16:00:00.000Z');
    const cases: Partial<AnyPopup>[] = [
      {},
      { enabled: false },
      {
        imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a.webp',
        imageMobile: '',
      },
      {
        imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a.webp',
        imageMobile: 'https://cdn.gogocash.co/app-open-popups/b.webp',
        startDate: '2026-08-01',
      },
      {
        imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a.webp',
        imageMobile: 'https://cdn.gogocash.co/app-open-popups/b.webp',
        endForever: false,
        endDate: '2026-07-25',
      },
    ];
    for (const overrides of cases) {
      const subject = popup(overrides);
      expect(contracts.hasAppOpenPopupArtwork(subject)).toBe(
        apiContract.hasAppOpenPopupArtwork(subject),
      );
      expect(contracts.isAppOpenPopupCustomerVisible(subject, now)).toBe(
        apiContract.isAppOpenPopupCustomerVisible(subject, now),
      );
      expect(contracts.getAppOpenPopupUiStatus(subject, now)).toBe(
        apiContract.getAppOpenPopupUiStatus(subject, now),
      );
    }
  });
});
