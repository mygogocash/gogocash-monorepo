import { PARTNER_TRACKING_HOSTS } from '@gogocash/contracts';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  IsNotPartnerTrackingUrl,
  PARTNER_TRACKING_URL_REFUSAL,
  isPartnerTrackingUrl,
} from './partner-tracking-url';
import {
  ACCESSTRADE_TRUSTED_TRACKING_HOSTS,
  IMPACT_TRUSTED_TRACKING_HOSTS,
  INVOLVE_TRUSTED_TRACKING_HOSTS,
} from './tracking-link-authority';

/*
 * #4938 (founder decision D12, 25 Oct 2026): a partner tracking link reaches a
 * member only through GoGoCash's own minting, never through a link an admin
 * types. These pin the one host list and the rule every admin link field uses.
 */

const REFUSAL_TEXT =
  "is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

/** Written out, not read from the list, so dropping a host fails here. */
const PARTNER_HOSTS = {
  involve_asia: [
    'invol.co',
    'invl.me',
    'invl.us',
    'invl.app',
    'invle.co',
    'invl.io',
    'miniurl.app',
  ],
  accesstrade: [
    'atth.me',
    'accesstrade.in.th',
    'accesstrade.co.id',
    'asean-accesstrade.net',
  ],
  optimise: ['omgt1.com', 'omguk.com', 'omgrefer.com'],
  impact: ['sjv.io', 'pxf.io', '7eer.net', 'evyy.net', 'impact.com'],
};

const OPS_HOST_SETTINGS = [
  'INVOLVE_TRACKING_HOSTS',
  'ACCESSTRADE_TRACKING_HOSTS',
  'IMPACT_TRACKING_HOSTS',
  'OPTIMISE_TRACKING_HOSTS',
] as const;
const savedSettings = Object.fromEntries(
  OPS_HOST_SETTINGS.map((key) => [key, process.env[key]]),
);

beforeEach(() => {
  for (const key of OPS_HOST_SETTINGS) delete process.env[key];
});

afterEach(() => {
  for (const key of OPS_HOST_SETTINGS) {
    const saved = savedSettings[key];
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});

describe('PARTNER_TRACKING_HOSTS (@gogocash/contracts, #4938)', () => {
  it('holds every host of the four partner networks', () => {
    expect(PARTNER_TRACKING_HOSTS).toEqual(PARTNER_HOSTS);
  });

  it('is the list the mint trusts, not a copy of it', () => {
    expect(INVOLVE_TRUSTED_TRACKING_HOSTS).toBe(
      PARTNER_TRACKING_HOSTS.involve_asia,
    );
    expect(ACCESSTRADE_TRUSTED_TRACKING_HOSTS).toBe(
      PARTNER_TRACKING_HOSTS.accesstrade,
    );
    expect(IMPACT_TRUSTED_TRACKING_HOSTS).toBe(PARTNER_TRACKING_HOSTS.impact);
  });
});

describe('isPartnerTrackingUrl (#4938)', () => {
  it.each(
    Object.entries(PARTNER_HOSTS).flatMap(([network, hosts]) =>
      hosts.map((host) => [network, host]),
    ),
  )('refuses a %s link on %s', (_network, host) => {
    expect(isPartnerTrackingUrl(`https://${host}/aff_c?offer_id=5031`)).toBe(
      true,
    );
  });

  it.each([
    ['a subdomain', 'https://go.invl.me/abc'],
    ['upper case', 'HTTPS://INVL.ME/ABC'],
    ['a subdomain in upper case', 'https://SHOP.ACCESSTRADE.IN.TH/x'],
    ['www and plain http', 'http://www.omgt1.com/x'],
    ['no scheme', 'invl.me/abc'],
    ['no scheme and a port', 'invl.me:443/abc'],
    ['a protocol-relative link', '//sjv.io/c/1'],
    ['backslashes', 'https:\\\\invl.me\\abc'],
    ['a user:password@ part', 'https://gogocash.co@invl.me/abc'],
    ['a trailing dot', 'https://invl.me./abc'],
    ['an encoded dot in the host', 'https://invl%2Eme/abc'],
    ['the whole link encoded', 'https%3A%2F%2Finvl.me%2Fabc'],
    ['the whole link encoded twice', 'https%253A%252F%252Finvl.me%252Fabc'],
    [
      'a redirect wrapping it',
      'https://www.google.com/url?q=https%3A%2F%2Finvl.me%2Fabc',
    ],
    ['full-width letters', 'https://ｉｎｖｌ.ｍｅ/x'],
    ['spaces around it', '  https://invl.me/abc  '],
    [
      'our Impact click path on a brand domain',
      'https://envato.market/c/6999675/123/456',
    ],
  ])('refuses %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(true);
  });

  it('refuses a host ops trusted through INVOLVE_TRACKING_HOSTS', () => {
    process.env.INVOLVE_TRACKING_HOSTS = 'go.example-involve.com';
    expect(isPartnerTrackingUrl('https://go.example-involve.com/x')).toBe(true);
  });

  it.each([
    ['blank', ''],
    ['spaces', '   '],
    ['a merchant page', 'https://shopee.co.th/flash_sale'],
    ['a Lazada product', 'https://www.lazada.co.th/products/x-i1.html'],
    ['our own app', 'https://app.gogocash.co/quest'],
    ['an in-app destination key', 'quest'],
    ['a brand destination key', 'shop:6512ab34cd56ef7890123456'],
    ['a category destination key', 'category:Health & Beauty'],
    ['an in-app path', '/category/Health & Beauty'],
    ['a look-alike host', 'https://notinvl.me/x'],
    [
      'a partner host used as a label of another domain',
      'https://invl.me.example.com/x',
    ],
    ['another Impact account click path', 'https://example.com/c/1234567/1/2'],
    ['a stray percent sign', 'https://example.com/50%-off'],
    ['a mailto link', 'mailto:team@gogocash.co'],
  ])('allows %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(false);
  });

  it.each([[undefined], [null], [42], [{}], [['https://invl.me/x']]])(
    'treats %p as no link',
    (value) => {
      expect(isPartnerTrackingUrl(value)).toBe(false);
    },
  );
});

class LinkProbe {
  @IsNotPartnerTrackingUrl()
  link?: unknown;
}

describe('IsNotPartnerTrackingUrl (#4938)', () => {
  it('uses the one plain message', () => {
    expect(PARTNER_TRACKING_URL_REFUSAL).toBe(REFUSAL_TEXT);
  });

  it('refuses a partner link as "<field> <message>"', async () => {
    const errors = await validate(
      plainToInstance(LinkProbe, { link: 'https://invl.me/x' }),
    );
    expect(errors.map((error) => error.constraints)).toEqual([
      { isNotPartnerTrackingUrl: `link ${REFUSAL_TEXT}` },
    ]);
  });

  it('reads the url of a link object (the floating widget link)', async () => {
    const errors = await validate(
      plainToInstance(LinkProbe, {
        link: { kind: 'external', url: 'https://atth.me/x' },
      }),
    );
    expect(errors).toHaveLength(1);
  });

  it.each([
    ['a merchant page', 'https://shopee.co.th/'],
    ['an in-app link object', { kind: 'app', destination: 'quest' }],
    ['no value', undefined],
  ])('passes %s', async (_label, link) => {
    await expect(
      validate(plainToInstance(LinkProbe, { link })),
    ).resolves.toHaveLength(0);
  });
});

/*
 * #4938 slice 1 review: links another app opens (L1), bare hosts in a query
 * (L2), the length cap (L3), and the decoding and ops-host cases no test held
 * (L6).
 */

/** A merchant page of exactly `length` characters. */
function merchantPageOfLength(length: number): string {
  const base = 'https://shopee.co.th/flash_sale?q=';
  return `${base}${'a'.repeat(length - base.length)}`;
}

const TOO_LONG_TEXT =
  'is longer than 4096 characters, too long to check for a partner tracking link.';

describe('isPartnerTrackingUrl: links another app opens (#4938 review L1)', () => {
  it.each([
    ['Chrome on iOS', 'googlechrome://invl.me/abc'],
    ['Chrome on iOS over https', 'googlechromes://invl.me/abc'],
    ['Safari', 'x-safari-https://invl.me/abc'],
    ['an Android intent', 'intent://invl.me/abc#Intent;scheme=https;end'],
    [
      'an SMS link carrying it',
      'sms:+66812345678?body=https%3A%2F%2Finvl.me%2Fabc',
    ],
    ['a tab inside a protocol-relative link', '/\t/invl.me/abc'],
    [
      'a Chrome link wrapped in a redirect',
      'https://www.google.com/url?q=googlechrome%3A%2F%2Finvl.me%2Fabc',
    ],
  ])('refuses %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(true);
  });

  it('still refuses a Chrome link carrying it in a query', () => {
    expect(
      isPartnerTrackingUrl(
        'googlechrome://navigate?url=https%3A%2F%2Finvl.me%2Fabc',
      ),
    ).toBe(true);
  });

  it.each([
    [
      'a Chrome link to a merchant page',
      'googlechrome://shopee.co.th/flash_sale',
    ],
    ['an app link to an in-app page', 'gogocash://quest'],
  ])('allows %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(false);
  });
});

describe('isPartnerTrackingUrl: query values (#4938 review L2)', () => {
  it.each([
    [
      'a bare partner host as a tracking parameter',
      'https://www.agoda.com/?utm_source=impact.com',
    ],
    [
      'a search for a partner host',
      'https://shopee.co.th/search?keyword=invl.me',
    ],
  ])('allows %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(false);
  });

  it.each([
    [
      'a protocol-relative link wrapped in a redirect',
      'https://www.google.com/url?q=%2F%2Finvl.me%2Fabc',
    ],
    [
      'a link wrapped in a redirect and encoded twice',
      'https://www.google.com/url?q=https%253A%252F%252Finvl.me%252Fabc',
    ],
  ])('still refuses %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(true);
  });
});

describe('isPartnerTrackingUrl: length (#4938 review L3)', () => {
  it('refuses a value longer than 4096 characters unread, even a merchant page', () => {
    expect(isPartnerTrackingUrl(merchantPageOfLength(4097))).toBe(true);
  });

  it('still reads a value of exactly 4096 characters', () => {
    expect(isPartnerTrackingUrl(merchantPageOfLength(4096))).toBe(false);
  });

  it('names a value too long to check as "<field> <message>"', async () => {
    const errors = await validate(
      plainToInstance(LinkProbe, { link: merchantPageOfLength(4097) }),
    );
    expect(errors.map((error) => error.constraints)).toEqual([
      { isNotPartnerTrackingUrl: `link ${TOO_LONG_TEXT}` },
    ]);
  });
});

describe('isPartnerTrackingUrl: decoding and ops hosts (#4938 review L6)', () => {
  it('refuses the whole link encoded three times', () => {
    expect(
      isPartnerTrackingUrl('https%25253A%25252F%25252Finvl.me%25252Fabc'),
    ).toBe(true);
  });

  it.each([
    ['ACCESSTRADE_TRACKING_HOSTS', 'go.example-accesstrade.com'],
    ['IMPACT_TRACKING_HOSTS', 'go.example-impact.com'],
    ['OPTIMISE_TRACKING_HOSTS', 'go.example-optimise.com'],
  ])(
    'refuses a host ops trusted through %s, and only then',
    (setting, host) => {
      expect(isPartnerTrackingUrl(`https://${host}/x`)).toBe(false);
      process.env[setting] = host;
      expect(isPartnerTrackingUrl(`https://${host}/x`)).toBe(true);
    },
  );
});
