import { findForbiddenEngagementFields } from '@gogocash/contracts';

import { resolveFloatingWidgetMediaHost } from './floating-widget-media';
import {
  selectActiveFloatingWidget,
  toAdminFloatingWidget,
  toStoredFloatingWidget,
  type StoredFloatingWidgetRow,
} from './floating-widget.mapping';

const MEDIA = 'https://media.gogocash.co';
/** The default media host: still art in /floating-widget/, animated in /floating-widget-animated/. */
const HOST = resolveFloatingWidgetMediaHost({});
/** 2026-09-27 12:00 Asia/Bangkok. */
const NOW = new Date('2026-09-27T05:00:00.000Z');

function row(
  overrides: Partial<StoredFloatingWidgetRow> = {},
): StoredFloatingWidgetRow {
  return {
    widget_id: 'fw-a',
    enabled: true,
    priority: 10,
    label: 'Daily quest',
    image_static_url: `${MEDIA}/floating-widget/a.webp`,
    image_animated_url: null,
    motion: 'bob',
    link_kind: 'app',
    link: 'quest',
    starts_at: new Date('2026-09-26T17:00:00.000Z'),
    ends_at: new Date('2026-09-28T17:00:00.000Z'),
    ...overrides,
  };
}

describe('selectActiveFloatingWidget', () => {
  it('maps the live widget to the public contract shape', () => {
    expect(selectActiveFloatingWidget([row()], NOW, HOST)).toEqual({
      id: 'fw-a',
      label: 'Daily quest',
      imageUrl: `${MEDIA}/floating-widget/a.webp`,
      animatedImageUrl: null,
      motion: 'bob',
      link: { kind: 'app', destination: 'quest' },
      endsAt: '2026-09-28T17:00:00.000Z',
    });
  });

  it('maps an external https link and an animated image', () => {
    const widget = selectActiveFloatingWidget(
      [
        row({
          link_kind: 'external',
          link: 'https://www.gogocash.co/promo',
          image_animated_url: `${MEDIA}/floating-widget-animated/a.gif`,
          motion: 'wiggle',
        }),
      ],
      NOW,
      HOST,
    );
    expect(widget?.link).toEqual({
      kind: 'external',
      url: 'https://www.gogocash.co/promo',
    });
    expect(widget?.animatedImageUrl).toBe(
      `${MEDIA}/floating-widget-animated/a.gif`,
    );
    expect(widget?.motion).toBe('wiggle');
  });

  it('returns the single enabled, in-window widget with the highest priority', () => {
    const widget = selectActiveFloatingWidget(
      [
        row({ widget_id: 'low', priority: 5 }),
        row({ widget_id: 'high-disabled', priority: 99, enabled: false }),
        row({ widget_id: 'high', priority: 50 }),
        row({
          widget_id: 'highest-expired',
          priority: 100,
          ends_at: new Date('2026-09-27T04:59:59.999Z'),
        }),
      ],
      NOW,
      HOST,
    );
    expect(widget?.id).toBe('high');
  });

  it('breaks a priority tie by set order', () => {
    const widget = selectActiveFloatingWidget(
      [row({ widget_id: 'first' }), row({ widget_id: 'second' })],
      NOW,
      HOST,
    );
    expect(widget?.id).toBe('first');
  });

  it('treats the window as [startsAt, endsAt): not readable before it opens, gone at its end', () => {
    const startsAt = new Date('2026-09-27T05:00:00.000Z');
    const endsAt = new Date('2026-09-27T06:00:00.000Z');
    const rows = [row({ starts_at: startsAt, ends_at: endsAt })];

    expect(
      selectActiveFloatingWidget(rows, new Date(startsAt.getTime() - 1), HOST),
    ).toBeNull();
    expect(selectActiveFloatingWidget(rows, startsAt, HOST)?.id).toBe('fw-a');
    expect(
      selectActiveFloatingWidget(rows, new Date(endsAt.getTime() - 1), HOST)
        ?.id,
    ).toBe('fw-a');
    expect(selectActiveFloatingWidget(rows, endsAt, HOST)).toBeNull();
  });

  it('evaluates the window on absolute instants, so the Bangkok midnight boundary is exact', () => {
    // 2026-09-28 00:00 Asia/Bangkok = 2026-09-27T17:00Z.
    const rows = [
      row({
        starts_at: new Date('2026-09-27T17:00:00.000Z'),
        ends_at: new Date('2026-09-28T17:00:00.000Z'),
      }),
    ];
    expect(
      selectActiveFloatingWidget(
        rows,
        new Date('2026-09-27T16:59:59.999Z'),
        HOST,
      ),
    ).toBeNull();
    expect(
      selectActiveFloatingWidget(
        rows,
        new Date('2026-09-27T17:00:00.000Z'),
        HOST,
      )?.id,
    ).toBe('fw-a');
  });

  it('hides a stored widget whose link or media no longer validates instead of serving it', () => {
    const broken: StoredFloatingWidgetRow[] = [
      row({ widget_id: 'bad-key', link: 'not-a-destination' }),
      row({ widget_id: 'bad-param', link: 'shop:' }),
      row({
        widget_id: 'http-link',
        link_kind: 'external',
        link: 'http://www.gogocash.co',
      }),
      row({
        widget_id: 'js-link',
        link_kind: 'external',
        link: 'javascript:alert(1)',
      }),
      row({ widget_id: 'bad-kind', link_kind: 'deeplink' }),
      row({
        widget_id: 'foreign-image',
        image_static_url: 'https://evil.example/a.webp',
      }),
      row({
        widget_id: 'foreign-animated',
        image_animated_url: 'https://evil.example/a.gif',
      }),
      // On the media host but outside the widget's byte-checked folders.
      row({
        widget_id: 'popup-folder-image',
        image_static_url: `${MEDIA}/app-open-popups/1-hero.png`,
      }),
      row({
        widget_id: 'popup-folder-animated',
        image_animated_url: `${MEDIA}/app-open-popups/1-10mb-loop.gif`,
      }),
      // Animated art in the static slot would animate under Reduce Motion.
      row({
        widget_id: 'animated-as-static',
        image_static_url: `${MEDIA}/floating-widget-animated/1-loop.gif`,
      }),
      row({
        widget_id: 'static-as-animated',
        image_animated_url: `${MEDIA}/floating-widget/1-bubble.webp`,
      }),
      row({ widget_id: 'bad-motion', motion: 'spin' }),
      row({ widget_id: 'blank-label', label: '   ' }),
      row({ widget_id: 'bad-dates', starts_at: 'soon', ends_at: null }),
      row({ widget_id: 'string-enabled', enabled: 'true' }),
    ];
    for (const candidate of broken) {
      expect(selectActiveFloatingWidget([candidate], NOW, HOST)).toBeNull();
    }
    // A valid lower-priority widget still wins over a broken higher one.
    expect(
      selectActiveFloatingWidget(
        [row({ widget_id: 'bad', priority: 99, link: '' }), row()],
        NOW,
        HOST,
      )?.id,
    ).toBe('fw-a');
  });

  it('never carries tracking or destination-url fields, and exposes no schedule start', () => {
    const widget = selectActiveFloatingWidget([row()], NOW, HOST);
    // `link` is the widget's own closed destination by contract (D11); every
    // other engagement-forbidden key (tracking_link, destination_url, code…)
    // must be absent.
    expect(findForbiddenEngagementFields(widget)).toEqual(['link']);
    expect(Object.keys(widget?.link ?? {}).sort()).toEqual([
      'destination',
      'kind',
    ]);
    expect(Object.keys(widget ?? {}).sort()).toEqual([
      'animatedImageUrl',
      'endsAt',
      'id',
      'imageUrl',
      'label',
      'link',
      'motion',
    ]);
  });

  it('returns null for an empty or missing set', () => {
    expect(selectActiveFloatingWidget([], NOW, HOST)).toBeNull();
  });
});

describe('toStoredFloatingWidget / toAdminFloatingWidget', () => {
  it('stores instants as Dates, trims the label and app key, and mints an id when absent', () => {
    const stored = toStoredFloatingWidget({
      enabled: true,
      priority: 3,
      label: '  Spin & win ',
      imageStaticUrl: `${MEDIA}/floating-widget/a.webp`,
      imageAnimatedUrl: null,
      motion: 'pulse',
      link: { kind: 'app', destination: ' shop:abc123 ' },
      startsAt: '2026-09-28T00:00:00+07:00',
      endsAt: '2026-09-29T00:00:00+07:00',
    });
    expect(stored.widget_id).toMatch(/^fw-[A-Za-z0-9_-]{1,61}$/);
    expect(stored).toMatchObject({
      enabled: true,
      priority: 3,
      label: 'Spin & win',
      image_animated_url: null,
      motion: 'pulse',
      link_kind: 'app',
      link: 'shop:abc123',
    });
    expect((stored.starts_at as Date).toISOString()).toBe(
      '2026-09-27T17:00:00.000Z',
    );
    expect((stored.ends_at as Date).toISOString()).toBe(
      '2026-09-28T17:00:00.000Z',
    );
  });

  it('keeps a supplied widget id stable across edits and stores the external url', () => {
    const stored = toStoredFloatingWidget({
      widgetId: 'fw-keep',
      enabled: false,
      priority: 0,
      label: 'Promo',
      imageStaticUrl: `${MEDIA}/floating-widget/a.webp`,
      imageAnimatedUrl: `${MEDIA}/floating-widget-animated/a.gif`,
      motion: 'none',
      link: { kind: 'external', url: 'https://www.gogocash.co/promo' },
      startsAt: '2026-09-28T00:00:00Z',
      endsAt: '2026-09-29T00:00:00Z',
    });
    expect(stored.widget_id).toBe('fw-keep');
    expect(stored.link_kind).toBe('external');
    expect(stored.link).toBe('https://www.gogocash.co/promo');
    expect(stored.image_animated_url).toBe(
      `${MEDIA}/floating-widget-animated/a.gif`,
    );
  });

  it('round-trips to the admin wire shape with UTC instants', () => {
    expect(toAdminFloatingWidget(row(), 0)).toEqual({
      widgetId: 'fw-a',
      enabled: true,
      priority: 10,
      label: 'Daily quest',
      imageStaticUrl: `${MEDIA}/floating-widget/a.webp`,
      imageAnimatedUrl: null,
      motion: 'bob',
      link: { kind: 'app', destination: 'quest' },
      startsAt: '2026-09-26T17:00:00.000Z',
      endsAt: '2026-09-28T17:00:00.000Z',
    });
  });

  it('shows a hand-edited broken row to the admin defensively instead of throwing', () => {
    const admin = toAdminFloatingWidget(
      {
        enabled: 'yes',
        priority: 'high',
        motion: 'spin',
        link_kind: 'external',
        starts_at: 'soon',
      },
      1,
    );
    expect(admin).toEqual({
      widgetId: 'fw-2',
      enabled: false,
      priority: 0,
      label: '',
      imageStaticUrl: '',
      imageAnimatedUrl: null,
      motion: 'none',
      link: { kind: 'external', url: '' },
      startsAt: '',
      endsAt: '',
    });
  });
});
