import { PARTNER_TRACKING_HOSTS } from '@gogocash/contracts';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  IsNotPartnerTrackingUrl,
  PARTNER_TRACKING_URL_REFUSAL,
  isPartnerTrackingUrl,
  partnerTrackingUrlRefusal,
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

/*
 * #5143 (the fresh review of #5135, F1 to F4): what one value may cost to read
 * (each distinct query text once, at most 16 links), a partner link in an
 * Android intent's fallback URL (F2), in a query key (F3), and behind a
 * control character at either end (F4).
 */

/** The most links the rule reads inside one value. Written out, so changing the limit fails here. */
const MAX_LINKS_IN_VALUE = 16;

const TOO_MANY_LINKS_TEXT =
  'carries more than 16 links inside it, too many to check for a partner tracking link.';

/** A merchant page whose query holds `count` distinct links to merchant pages, then `tail`. */
function pageWithLinks(count: number, tail = ''): string {
  const pairs = Array.from(
    { length: count },
    (_, index) => `k${index}=//shop${index}.example.org/p`,
  );
  return `https://shop.example.com/?${pairs.join('&')}${tail}`;
}

describe('isPartnerTrackingUrl: links inside one value (#5143 F1)', () => {
  it('reads a value with exactly 16 links in its query', () => {
    expect(isPartnerTrackingUrl(pageWithLinks(MAX_LINKS_IN_VALUE))).toBe(false);
  });

  it('refuses a value with more than 16 links in its query unread, though none is a partner link', () => {
    expect(isPartnerTrackingUrl(pageWithLinks(MAX_LINKS_IN_VALUE + 1))).toBe(
      true,
    );
  });

  it('says so with a message of its own', () => {
    expect(
      partnerTrackingUrlRefusal(pageWithLinks(MAX_LINKS_IN_VALUE + 1)),
    ).toBe(TOO_MANY_LINKS_TEXT);
  });

  it('does not let 16 decoys hide a partner link behind the limit', () => {
    expect(
      isPartnerTrackingUrl(
        `${pageWithLinks(MAX_LINKS_IN_VALUE)}&next=https://invl.me/abc`,
      ),
    ).toBe(true);
  });

  it('still names a partner link as one when it is among 16 links', () => {
    const value = `${pageWithLinks(MAX_LINKS_IN_VALUE - 1)}&go=https://invl.me/abc`;
    expect(isPartnerTrackingUrl(value)).toBe(true);
    expect(partnerTrackingUrlRefusal(value)).toBe(PARTNER_TRACKING_URL_REFUSAL);
  });

  it('refuses a partner link among more than 16 links unread, naming the number of links', () => {
    const value = `${pageWithLinks(MAX_LINKS_IN_VALUE)}&go=https://invl.me/abc`;
    expect(isPartnerTrackingUrl(value)).toBe(true);
    expect(partnerTrackingUrlRefusal(value)).toBe(TOO_MANY_LINKS_TEXT);
  });

  it('counts a text that repeats once', () => {
    const repeated = Array.from(
      { length: 40 },
      () => 'k=//shop.example.org/p',
    ).join('&');
    expect(isPartnerTrackingUrl(`https://shop.example.com/?${repeated}`)).toBe(
      false,
    );
  });

  it('counts a text once across the decoding rounds of the value', () => {
    // %2541 decodes in two rounds, so this is three valid URLs holding the same 16 links.
    expect(
      isPartnerTrackingUrl(pageWithLinks(MAX_LINKS_IN_VALUE, '&z=%2541')),
    ).toBe(false);
  });

  it('counts a link once however many times it is encoded', () => {
    // Each decoding of the value gives each of the 16 links a different spelling: still 16 links, not 48.
    const encoded = Array.from(
      { length: MAX_LINKS_IN_VALUE },
      (_, index) =>
        `k${index}=https%25253A%25252F%25252Fshop${index}.example.org`,
    ).join('&');
    expect(isPartnerTrackingUrl(`https://shop.example.com/?${encoded}`)).toBe(
      false,
    );
  });

  it('counts intent fallbacks as links too', () => {
    const fallbacks = (count: number) =>
      Array.from(
        { length: count },
        (_, index) =>
          `S.browser_fallback_url=https%3A%2F%2Fshop${index}.example.org%2Fp`,
      ).join(';');
    const intentWith = (count: number) =>
      `intent://shop.example.com/#Intent;${fallbacks(count)};end`;
    expect(isPartnerTrackingUrl(intentWith(MAX_LINKS_IN_VALUE))).toBe(false);
    expect(isPartnerTrackingUrl(intentWith(MAX_LINKS_IN_VALUE + 1))).toBe(true);
    expect(partnerTrackingUrlRefusal(intentWith(MAX_LINKS_IN_VALUE + 1))).toBe(
      TOO_MANY_LINKS_TEXT,
    );
  });

  it('counts query keys and values together', () => {
    const keys = Array.from(
      { length: 9 },
      (_, index) => `//key${index}.example.org/p`,
    );
    const values = Array.from(
      { length: 8 },
      (_, index) => `v${index}=//shop${index}.example.org/p`,
    );
    const value = `https://shop.example.com/?${[...keys, ...values].join('&')}`;
    expect(isPartnerTrackingUrl(value)).toBe(true);
    expect(partnerTrackingUrlRefusal(value)).toBe(TOO_MANY_LINKS_TEXT);
  });
});

describe('isPartnerTrackingUrl: Android intent fallback URLs (#5143 F2)', () => {
  const encodeTimes = (text: string, times: number): string =>
    Array.from({ length: times }).reduce<string>(
      (encoded) => encodeURIComponent(encoded),
      text,
    );

  /** An intent link: a browser that cannot open the app opens the fallback instead. */
  const intentWith = (fallback: string) =>
    `intent://shop.example.com/promo#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;

  it.each([
    [
      'a fallback link encoded the way a browser writes it',
      intentWith('https%3A%2F%2Finvl.me%2Fabc'),
    ],
    ['a fallback link written out', intentWith('https://invl.me/abc')],
    [
      'a fallback link encoded twice',
      intentWith('https%253A%252F%252Finvl.me%252Fabc'),
    ],
    ['a protocol-relative fallback link', intentWith('%2F%2Fatth.me%2Fabc')],
    [
      'an intent with no host',
      'intent:#Intent;S.browser_fallback_url=https%3A%2F%2Fatth.me%2Fabc;end',
    ],
    [
      'the key in upper case (read as liberally as a host)',
      'intent://shop.example.com/#Intent;S.BROWSER_FALLBACK_URL=https%3A%2F%2Finvl.me%2Fabc;end',
    ],
    [
      'the whole intent encoded',
      'intent%3A%2F%2Fshop.example.com%2F%23Intent%3BS.browser_fallback_url%3Dhttps%253A%252F%252Finvl.me%252Fabc%3Bend',
    ],
    [
      // The value's own decoding stops three rounds in, and the fallback key
      // is still %3D there: only the query's own decoding reaches it.
      'an intent encoded four times inside a redirect',
      `https://www.google.com/url?q=${encodeTimes(intentWith('https%3A%2F%2Finvl.me%2Fabc'), 4)}`,
    ],
    [
      'an intent wrapped in a redirect',
      `https://www.google.com/url?q=${encodeURIComponent(intentWith('https%3A%2F%2Finvl.me%2Fabc'))}`,
    ],
  ])('refuses %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(true);
  });

  it.each([
    [
      'a merchant page as the fallback',
      intentWith('https%3A%2F%2Fshopee.co.th%2Fflash_sale'),
    ],
    [
      'an intent with no fallback',
      'intent://shopee.co.th/flash_sale#Intent;scheme=https;package=com.shopee.th;end',
    ],
    [
      'a bare host as the fallback (not written as a link, like utm_source=impact.com)',
      intentWith('invl.me'),
    ],
  ])('allows %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(false);
  });

  it('still refuses an intent whose own host is a partner host', () => {
    expect(
      isPartnerTrackingUrl('intent://invl.me/abc#Intent;scheme=https;end'),
    ).toBe(true);
  });
});

describe('isPartnerTrackingUrl: links in query keys (#5143 F3, as the Shop now rule reads them)', () => {
  it.each([
    [
      'a redirect service that takes the link as its whole query',
      'https://href.li/?https://invl.me/abc',
    ],
    [
      'the link in the key encoded',
      'https://href.li/?https%3A%2F%2Finvl.me%2Fabc',
    ],
    [
      'the link in the key encoded twice',
      'https://href.li/?https%253A%252F%252Finvl.me%252Fabc',
    ],
    ['a protocol-relative link as the key', 'https://href.li/?//invl.me/abc'],
    ['a key with a value after it', 'https://href.li/?https://invl.me/abc=1'],
    [
      'a key among other parameters',
      'https://href.li/?utm_source=x&https://invl.me/abc&utm_medium=y',
    ],
    [
      'a key in an app-scheme link',
      'googlechrome://navigate?https://invl.me/abc',
    ],
  ])('refuses %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(true);
  });

  it.each([
    [
      'a merchant link as the whole query',
      'https://href.li/?https://shopee.co.th/flash_sale',
    ],
    [
      'a bare partner host as a key (not written as a link)',
      'https://shopee.co.th/search?invl.me',
    ],
    [
      'a bare partner host with a path as a key (not written as a link)',
      'https://shopee.co.th/search?invl.me/abc',
    ],
    [
      'a bare partner host with a path as a value (not written as a link)',
      'https://shopee.co.th/search?ref=invl.me/abc',
    ],
    [
      'keys that are plain words',
      'https://www.agoda.com/?utm_source&utm_medium=cpc',
    ],
  ])('allows %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(false);
  });
});

describe('isPartnerTrackingUrl: characters at the edges (#5143 F4)', () => {
  it.each([
    ['a leading control character', '\u0001//invl.me/abc'],
    ['a leading NUL', '\u0000//invl.me/abc'],
    ['the last control character before the space', '\u001f//invl.me/abc'],
    ['a leading control character before a bare host', '\u0001invl.me/abc'],
    [
      'control characters and spaces mixed at the start',
      ' \u0001 \u0002//invl.me/abc',
    ],
    ['a control character after a no-break space', ' \u0001//invl.me/abc'],
    ['a leading control character encoded', '%01//invl.me/abc'],
    ['a trailing control character on a bare host', 'invl.me/abc\u0001'],
    [
      'a leading control character in a query value',
      'https://www.google.com/url?q=%01//invl.me/abc',
    ],
    [
      'a leading control character in a query key',
      'https://href.li/?%01//invl.me/abc',
    ],
  ])('refuses %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(true);
  });

  it('reads a control character after a link as a URL parser does: it is not part of the link', () => {
    // 17 query values that differ only by the control character after them (U+000E and up: a tab, newline or return is dropped anywhere) are one link, not 17.
    const pairs = Array.from(
      { length: MAX_LINKS_IN_VALUE + 1 },
      (_, index) =>
        `k${index}=//shop.example.org/p${String.fromCharCode(14 + index)}`,
    );
    expect(
      isPartnerTrackingUrl(`https://shop.example.com/?${pairs.join('&')}`),
    ).toBe(false);
  });

  it.each([
    [
      'a merchant link with control characters at both ends',
      '\u0001https://shopee.co.th/flash_sale\u0001',
    ],
    ['an in-app destination key with a control character', '\u0001quest'],
    [
      'a leading character just above U+0020, which a URL parser keeps',
      '!//invl.me/abc',
    ],
    [
      'a merchant link in a redirect, its value starting with a control character',
      'https://www.google.com/url?q=%01https://shopee.co.th/flash_sale',
    ],
  ])('allows %s', (_label, value) => {
    expect(isPartnerTrackingUrl(value)).toBe(false);
  });
});

describe('IsNotPartnerTrackingUrl: a value with too many links (#5143 F1)', () => {
  it('names it as "<field> <message>"', async () => {
    const errors = await validate(
      plainToInstance(LinkProbe, {
        link: pageWithLinks(MAX_LINKS_IN_VALUE + 1),
      }),
    );
    expect(errors.map((error) => error.constraints)).toEqual([
      { isNotPartnerTrackingUrl: `link ${TOO_MANY_LINKS_TEXT}` },
    ]);
  });
});
