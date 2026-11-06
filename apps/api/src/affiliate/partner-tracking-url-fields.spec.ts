import 'reflect-metadata';
import { BadRequestException, ValidationPipe, type Type } from '@nestjs/common';

import {
  SaveLandingRailsDto,
  UpdateBannerHomeBodyDto,
  UpdateSpecificPageBannerBodyDto,
} from 'src/admin/dto/update-admin.dto';
import { ReplaceAppOpenPopupsDto } from 'src/app-open-popup/dto/app-open-popup.dto';
import { CreateBrandDto } from 'src/brand/dto/create-brand.dto';
import { UpdateBrandDto } from 'src/brand/dto/update-brand.dto';
import {
  CreateCatalogBannerDto,
  UpdateCatalogBannerDto,
  UpdateShopDto,
} from 'src/catalog/dto/catalog.dto';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { ReplaceFloatingWidgetSetDto } from 'src/floating-widget/dto/floating-widget.dto';

/*
 * #4938 (founder decision D12): every free-text admin link field refuses a
 * partner tracking link with a 400, through the exact global pipe main.ts
 * uses. One row per field; a normal https link and a blank value still save.
 */

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);

const REFUSAL_TEXT =
  "is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

const MERCHANT_PAGE = 'https://shopee.co.th/flash_sale';

const PARTNER_LINKS = [
  ['an Involve link', 'https://invl.me/abc123'],
  ['an AccessTrade link', 'https://atth.me/abc123'],
  ['an Optimise link', 'https://omgt1.com/abc123'],
  ['an Impact link', 'https://sjv.io/abc123'],
  ['a subdomain in upper case', 'https://GO.INVL.ME/abc123'],
  ['an encoded host', 'https://invl%2Eme/abc123'],
  ['a link with no scheme', 'invl.me/abc123'],
] as const;

/** 'saved', or the 400's messages. */
async function outcome(
  metatype: Type<unknown>,
  body: unknown,
): Promise<'saved' | string[]> {
  try {
    await pipe.transform(body, { type: 'body', metatype, data: '' });
    return 'saved';
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    const { message } = error.getResponse() as { message?: unknown };
    return Array.isArray(message) ? message.map(String) : [String(message)];
  }
}

function popup(link: unknown) {
  return {
    imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    imageMobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link,
    duration: '5',
    startDate: '',
    endForever: true,
    endDate: '',
    enabled: true,
    // Required since #5117: where the popup may show.
    platforms: ['web', 'ios', 'android'],
  };
}

function widget(link: unknown) {
  return {
    enabled: true,
    priority: 10,
    label: 'Daily quest',
    imageStaticUrl: 'https://media.gogocash.co/floating-widget/a.webp',
    imageAnimatedUrl: null,
    motion: 'bob',
    link,
    startsAt: '2026-11-01T00:00:00+07:00',
    endsAt: '2026-11-08T00:00:00+07:00',
  };
}

type FieldCase = {
  name: string;
  metatype: Type<unknown>;
  /** How the 400 names the field. */
  path: string;
  body: (value: string) => unknown;
  /** The body with the field blank (or an in-app link); null where the field never accepted a blank. */
  blank: unknown;
};

const bannerSlot = (slot: number): FieldCase => ({
  name: `POST /admin/banner-home and /admin/banner-all-brand-page link_${slot}`,
  metatype: UpdateBannerHomeBodyDto,
  path: `link_${slot}`,
  body: (value) => ({ [`link_${slot}`]: value }),
  blank: { [`link_${slot}`]: '' },
});

const specificPageSlot = (slot: number): FieldCase => ({
  name: `POST /admin/banner-specific-page/:target link_${slot}`,
  metatype: UpdateSpecificPageBannerBodyDto,
  path: `link_${slot}`,
  body: (value) => ({ [`link_${slot}`]: value }),
  blank: { [`link_${slot}`]: '' },
});

const FIELDS: FieldCase[] = [
  ...[1, 2, 3, 4, 5].map(bannerSlot),
  ...[1, 2, 3].map(specificPageSlot),
  {
    name: 'PUT /admin/landing-rails rails[].link',
    metatype: SaveLandingRailsDto,
    path: 'rails.0.link',
    body: (value) => ({ rails: [{ railId: 'deals', link: value }] }),
    blank: { rails: [{ railId: 'deals', link: '' }] },
  },
  {
    name: 'POST /admin/catalog/banners cta_value',
    metatype: CreateCatalogBannerDto,
    path: 'cta_value',
    body: (value) => ({
      title: 'Payday sale',
      image_url: 'https://media.gogocash.co/catalog/banner.webp',
      placement: 'home_hero',
      cta_type: 'url',
      cta_value: value,
    }),
    blank: {
      title: 'Payday sale',
      image_url: 'https://media.gogocash.co/catalog/banner.webp',
      placement: 'home_hero',
      cta_value: '',
    },
  },
  {
    name: 'PUT /admin/catalog/banners/:id cta_value',
    metatype: UpdateCatalogBannerDto,
    path: 'cta_value',
    body: (value) => ({ cta_type: 'url', cta_value: value }),
    blank: { cta_value: '' },
  },
  {
    name: 'PUT /admin/app-open-popups popups[].link',
    metatype: ReplaceAppOpenPopupsDto,
    path: 'popups.0.link',
    body: (value) => ({ popups: [popup(value)] }),
    blank: { popups: [popup('')] },
  },
  {
    name: 'PUT /admin/floating-widget/:market widgets[].link.url',
    metatype: ReplaceFloatingWidgetSetDto,
    path: 'widgets.0.link',
    body: (value) => ({ widgets: [widget({ kind: 'external', url: value })] }),
    blank: { widgets: [widget({ kind: 'app', destination: 'quest' })] },
  },
  {
    name: 'POST /brand support_url',
    metatype: CreateBrandDto,
    path: 'support_url',
    body: (value) => ({ brand_name: 'Agoda', support_url: value }),
    blank: null,
  },
  {
    name: 'PATCH /brand/:id support_url',
    metatype: UpdateBrandDto,
    path: 'support_url',
    body: (value) => ({ support_url: value }),
    blank: null,
  },
  {
    name: 'PUT /admin/catalog/shops/:brandId support_url',
    metatype: UpdateShopDto,
    path: 'support_url',
    body: (value) => ({ support_url: value }),
    blank: null,
  },
];

describe.each(FIELDS)('$name (#4938)', ({ metatype, path, body }) => {
  it.each([...PARTNER_LINKS])(
    'refuses %s with a 400 and the plain message',
    async (_label, link) => {
      expect(await outcome(metatype, body(link))).toEqual(
        expect.arrayContaining([`${path} ${REFUSAL_TEXT}`]),
      );
    },
  );

  it('still saves a normal https link', async () => {
    expect(await outcome(metatype, body(MERCHANT_PAGE))).toBe('saved');
  });
});

describe.each(FIELDS.filter((field) => field.blank !== null))(
  '$name blank (#4938)',
  ({ metatype, blank }) => {
    it('still saves a blank value or an in-app link', async () => {
      expect(await outcome(metatype, blank)).toBe('saved');
    });
  },
);

/*
 * #4938 slice 1 review (L3): banner and landing-rail links take at most 2048
 * characters, like the pop-up and floating widget links and the Shop now page.
 * A longer link answers 400 with the length message alone.
 */
const LENGTH_CAPPED: ReadonlySet<Type<unknown>> = new Set<Type<unknown>>([
  UpdateBannerHomeBodyDto,
  UpdateSpecificPageBannerBodyDto,
  SaveLandingRailsDto,
]);

/** A merchant page of exactly `length` characters. */
function merchantPageOfLength(length: number): string {
  const base = `${MERCHANT_PAGE}?q=`;
  return `${base}${'a'.repeat(length - base.length)}`;
}

describe.each(FIELDS.filter((field) => LENGTH_CAPPED.has(field.metatype)))(
  '$name length (#4938 review L3)',
  ({ metatype, path, body }) => {
    it('refuses a link longer than 2048 characters with the length message alone', async () => {
      expect(await outcome(metatype, body(merchantPageOfLength(2049)))).toEqual(
        [`${path} must be shorter than or equal to 2048 characters`],
      );
    });

    it('still saves a link of exactly 2048 characters', async () => {
      expect(await outcome(metatype, body(merchantPageOfLength(2048)))).toBe(
        'saved',
      );
    });
  },
);
