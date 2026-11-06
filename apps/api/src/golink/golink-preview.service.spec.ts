import { Logger } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import {
  fetchGoLinkPreview,
  GolinkPreviewService,
  requestPinnedHttps,
  type GoLinkPreviewNetwork,
  type GoLinkPreviewNetworkResponse,
} from './golink-preview.service';

jest.mock('node:https', () => ({ request: jest.fn() }));
// No spec in this file may reach real DNS: the default network's lookup is
// faked, and only the service-level logging test below drives it.
jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));

const mockedHttpsRequest = jest.mocked(httpsRequest);
const mockedLookup = jest.mocked(lookup);

const EMPTY_PREVIEW = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  // #1410 — null on every failure path, so a caller can tell "we never found
  // out where this lands" apart from "it lands here".
  resolvedUrl: null,
};

function response(
  statusCode: number,
  options: {
    location?: string;
    chunks?: Uint8Array[];
    contentLength?: string;
  } = {},
): GoLinkPreviewNetworkResponse & { dispose: jest.Mock } {
  const dispose = jest.fn();
  return {
    statusCode,
    headers: {
      location: options.location,
      'content-length': options.contentLength,
    },
    body: (async function* () {
      for (const chunk of options.chunks ?? []) {
        yield chunk;
      }
    })(),
    dispose,
  };
}

function network(
  options: {
    addresses?: Record<string, Array<{ address: string; family: 4 | 6 }>>;
    responses?: GoLinkPreviewNetworkResponse[];
  } = {},
) {
  const responses = [...(options.responses ?? [])];
  const resolve = jest.fn(async (hostname: string) =>
    options.addresses?.[hostname]
      ? [...options.addresses[hostname]]
      : [{ address: '93.184.216.34', family: 4 as const }],
  );
  const request = jest.fn(async () => {
    const next = responses.shift();
    if (!next) {
      throw new Error('Unexpected preview request');
    }
    return next;
  });
  return { resolve, request } satisfies GoLinkPreviewNetwork;
}

describe('fetchGoLinkPreview', () => {
  afterEach(() => {
    jest.useRealTimers();
    mockedHttpsRequest.mockReset();
  });

  it('returns the empty response shape for a rejected URL without resolving it', async () => {
    const previewNetwork = network();

    await expect(
      fetchGoLinkPreview('http://shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(previewNetwork.resolve).not.toHaveBeenCalled();
    expect(previewNetwork.request).not.toHaveBeenCalled();
  });

  it('resolves, pins, and streams a legitimate marketplace preview', async () => {
    const html = Buffer.from(
      '<meta property="og:title" content="Shopee deal" />',
    );
    const success = response(200, { chunks: [html] });
    const previewNetwork = network({
      addresses: {
        's.shopee.co.th': [
          { address: '93.184.216.34', family: 4 },
          { address: '2606:4700:4700::1111', family: 6 },
        ],
      },
      responses: [success],
    });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/product/1', previewNetwork),
    ).resolves.toEqual({
      title: 'Shopee deal',
      imageUrl: null,
      description: null,
      price: null,
      // No redirect on this path, so the walk ends where it started.
      resolvedUrl: 'https://s.shopee.co.th/product/1',
    });
    expect(previewNetwork.resolve).toHaveBeenCalledWith('s.shopee.co.th');
    expect(previewNetwork.request).toHaveBeenCalledWith(
      expect.objectContaining({ hostname: 's.shopee.co.th' }),
      { address: '93.184.216.34', family: 4 },
      expect.any(AbortSignal),
    );
  });

  it('rejects a DNS answer set when any address is unsafe', async () => {
    const previewNetwork = network({
      addresses: {
        's.shopee.co.th': [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ],
      },
    });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/product/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(previewNetwork.request).not.toHaveBeenCalled();
  });

  /**
   * #1410 — the redirect walk already knows where a short link lands, and threw
   * it away. A pasted `s.shopee.co.th/...` reaches the mint un-expanded, so the
   * provider is handed a host with no product identity in it and the member is
   * dropped on the store root. Nothing here proves the member reaches the
   * product — that is the provider's answer to give — but the walk must stop
   * discarding the one URL that carries the product.
   */
  it('reports the product URL a short link finally resolved to (#1410)', async () => {
    const redirect = response(302, {
      location: 'https://shopee.co.th/opaanlp/33910323/46611519741',
    });
    const success = response(200, {
      chunks: [Buffer.from('<meta property="og:title" content="Product" />')],
    });
    const previewNetwork = network({ responses: [redirect, success] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/3LPkLZg1iP', previewNetwork),
    ).resolves.toEqual(
      expect.objectContaining({
        resolvedUrl: 'https://shopee.co.th/opaanlp/33910323/46611519741',
        title: 'Product',
      }),
    );
  });

  /*
   * #2587 slice 2 — a walk that redirected to its destination and then got a
   * non-2xx there (a marketplace bot wall, a 404 product page) has still learned
   * where the link lands. Discarding that turned a resolvable short link into
   * `link_unresolved`. Only the Open Graph fields are unknown.
   */
  it('keeps the resolved destination when the final hop answers non-2xx (#2587)', async () => {
    const redirect = response(302, {
      location: 'https://shopee.co.th/opaanlp/33910323/46611519741',
    });
    const blocked = response(403);
    const previewNetwork = network({ responses: [redirect, blocked] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/3LPkLZg1iP', previewNetwork),
    ).resolves.toEqual({
      ...EMPTY_PREVIEW,
      resolvedUrl: 'https://shopee.co.th/opaanlp/33910323/46611519741',
    });
    expect(blocked.dispose).toHaveBeenCalled();
  });

  it('still reports nothing when the first request answers non-2xx without redirecting (#2587)', async () => {
    const previewNetwork = network({ responses: [response(404)] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/3LPkLZg1iP', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
  });

  it('reports the requested URL as resolved when nothing redirected (#1410)', async () => {
    const success = response(200, {
      chunks: [Buffer.from('<meta property="og:title" content="Direct" />')],
    });
    const previewNetwork = network({ responses: [success] });

    await expect(
      fetchGoLinkPreview(
        'https://shopee.co.th/opaanlp/33910323/46611519741',
        previewNetwork,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        resolvedUrl: 'https://shopee.co.th/opaanlp/33910323/46611519741',
      }),
    );
  });

  it('revalidates and pins every safe redirect before requesting it', async () => {
    const redirect = response(302, {
      location: 'https://www.lazada.co.th/item/2',
    });
    const success = response(200, {
      chunks: [
        Buffer.from('<meta property="og:title" content="Lazada deal" />'),
      ],
    });
    const previewNetwork = network({ responses: [redirect, success] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(expect.objectContaining({ title: 'Lazada deal' }));
    expect(previewNetwork.resolve).toHaveBeenNthCalledWith(1, 's.shopee.co.th');
    expect(previewNetwork.resolve).toHaveBeenNthCalledWith(
      2,
      'www.lazada.co.th',
    );
    expect(previewNetwork.request).toHaveBeenCalledTimes(2);
    expect(redirect.dispose).toHaveBeenCalledTimes(1);
  });

  it.each([
    'http://shopee.co.th/private',
    'https://169.254.169.254/latest/meta-data',
    'https://shopee.co.th.evil.example/private',
    'https://user:password@shopee.co.th/private',
  ])('does not request an unsafe redirect target %s', async (location) => {
    const redirect = response(302, { location });
    const previewNetwork = network({ responses: [redirect] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(previewNetwork.request).toHaveBeenCalledTimes(1);
  });

  it('rejects an unsafe DNS result introduced by a redirect', async () => {
    const previewNetwork = network({
      addresses: {
        's.shopee.co.th': [{ address: '93.184.216.34', family: 4 }],
        'www.lazada.co.th': [{ address: '::1', family: 6 }],
      },
      responses: [
        response(302, { location: 'https://www.lazada.co.th/item/2' }),
      ],
    });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(previewNetwork.request).toHaveBeenCalledTimes(1);
  });

  it('rejects redirect loops before repeating a request', async () => {
    const previewNetwork = network({
      responses: [
        response(302, { location: '/item/2' }),
        response(302, { location: '/item/1' }),
      ],
    });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(previewNetwork.request).toHaveBeenCalledTimes(2);
  });

  it('rejects more than five redirects', async () => {
    const previewNetwork = network({
      responses: Array.from({ length: 6 }, (_, index) =>
        response(302, { location: `/item/${index + 2}` }),
      ),
    });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(previewNetwork.request).toHaveBeenCalledTimes(6);
  });

  it('stops streaming without retaining bytes beyond 512 KiB', async () => {
    const oversized = response(200, {
      chunks: [Buffer.alloc(512 * 1024), Buffer.from('x')],
    });
    const previewNetwork = network({ responses: [oversized] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(oversized.dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects a declared body larger than 512 KiB before reading it', async () => {
    const oversized = response(200, {
      contentLength: String(512 * 1024 + 1),
      chunks: [Buffer.from('must not be consumed')],
    });
    const previewNetwork = network({ responses: [oversized] });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/item/1', previewNetwork),
    ).resolves.toEqual(EMPTY_PREVIEW);
    expect(oversized.dispose).toHaveBeenCalledTimes(1);
  });

  it('aborts a stalled DNS resolution after the shared five-second budget', async () => {
    jest.useFakeTimers();
    const previewNetwork: GoLinkPreviewNetwork = {
      resolve: jest.fn(() => new Promise(() => undefined)),
      request: jest.fn(),
    };

    const pending = fetchGoLinkPreview(
      'https://s.shopee.co.th/item/1',
      previewNetwork,
    );
    const rejection = expect(pending).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(5_000);

    await rejection;
    expect(previewNetwork.request).not.toHaveBeenCalled();
  });
});

/*
 * #2587 port — the server resolver judges hosts outside the preview allowlist
 * (`oppo.com`, `central.co.th`) by their name alone. The walk must still refuse
 * every one of them before DNS: only allow-listed marketplace hosts are ever
 * fetched, so a member-pasted link cannot steer the API at an arbitrary or
 * internal address.
 */
describe('fetchGoLinkPreview: a ShopeeFood hop ends the walk (#4951)', () => {
  const SPF = 'https://spf.shopee.co.th/2gB3DolGuT';
  const MMP_FOOD =
    'https://mmp.shopee.co.th/mmp/v1/uls_click?storeId=10333767' +
    '&utm_medium=affiliate_food&utm_source=an_15310100007';
  const MMP_MARKETPLACE =
    'https://mmp.shopee.co.th/mmp/v1/uls_click?utm_medium=affiliates';

  it.each([
    ['spf', SPF],
    ['the food mmp hop', MMP_FOOD],
  ])(
    'stops at %s without requesting it, and reports it as where the link went',
    async (_label, foodHop) => {
      const previewNetwork = network({
        responses: [
          response(302, { location: foodHop }),
          response(302, { location: 'https://shopee.co.th/opaanlp' }),
          response(200),
        ],
      });

      await expect(
        fetchGoLinkPreview('https://s.shopee.co.th/8KpFUUfV1s', previewNetwork),
      ).resolves.toEqual({ ...EMPTY_PREVIEW, resolvedUrl: foodHop });
      expect(previewNetwork.request).toHaveBeenCalledTimes(1);
    },
  );

  it('never fetches a pasted ShopeeFood link', async () => {
    const previewNetwork = network();

    await expect(fetchGoLinkPreview(SPF, previewNetwork)).resolves.toEqual({
      ...EMPTY_PREVIEW,
      resolvedUrl: SPF,
    });
    expect(previewNetwork.resolve).not.toHaveBeenCalled();
    expect(previewNetwork.request).not.toHaveBeenCalled();
  });

  it('walks on through an ordinary Shopee mmp hop', async () => {
    const previewNetwork = network({
      responses: [
        response(302, { location: MMP_MARKETPLACE }),
        response(302, { location: 'https://shopee.co.th/opaanlp' }),
        response(200),
      ],
    });

    await expect(
      fetchGoLinkPreview('https://s.shopee.co.th/8KpFUUfV1s', previewNetwork),
    ).resolves.toEqual(
      expect.objectContaining({ resolvedUrl: 'https://shopee.co.th/opaanlp' }),
    );
    expect(previewNetwork.request).toHaveBeenCalledTimes(3);
  });
});

describe('fetchGoLinkPreview — no fetch off the allow-list (#2587)', () => {
  it.each([
    'https://www.oppo.com/th/',
    'https://central.co.th/product/1',
    'https://api.gogocash.co/admin',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://localhost/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[fd00::1]/x',
    'https://shopee.co.th.attacker.example/x',
    'file:///etc/passwd',
    'gopher://shopee.co.th/x',
  ])('never resolves or requests %s', async (url) => {
    const previewNetwork = network();

    await expect(fetchGoLinkPreview(url, previewNetwork)).resolves.toEqual(
      EMPTY_PREVIEW,
    );
    expect(previewNetwork.resolve).not.toHaveBeenCalled();
    expect(previewNetwork.request).not.toHaveBeenCalled();
  });
});

describe('GolinkPreviewService.preview — logging (#2587)', () => {
  afterEach(() => {
    mockedLookup.mockReset();
  });

  it('logs only the host on failure, never the path or a query token', async () => {
    mockedLookup.mockRejectedValueOnce(
      Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      await expect(
        new GolinkPreviewService().preview(
          'https://s.shopee.co.th/abc123?af_token=secret-session',
        ),
      ).resolves.toEqual(EMPTY_PREVIEW);

      expect(mockedLookup).toHaveBeenCalledWith('s.shopee.co.th', {
        all: true,
        verbatim: true,
      });
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('s.shopee.co.th');
      expect(message).not.toContain('abc123');
      expect(message).not.toContain('secret-session');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('requestPinnedHttps', () => {
  it('connects only to the approved address while preserving Host and TLS SNI', async () => {
    const responseStream = Object.assign(Readable.from([]), {
      statusCode: 200,
      headers: {},
    });
    const request = Object.assign(new EventEmitter(), { end: jest.fn() });
    mockedHttpsRequest.mockImplementation(((options, callback) => {
      callback?.(responseStream as never);
      return request;
    }) as unknown as typeof httpsRequest);

    await requestPinnedHttps(
      new URL('https://s.shopee.co.th/item/1'),
      { address: '93.184.216.34', family: 4 },
      new AbortController().signal,
    );

    const [options] = mockedHttpsRequest.mock.calls[0];
    expect(options).toEqual(
      expect.objectContaining({
        agent: false,
        family: 4,
        headers: expect.objectContaining({ Host: 's.shopee.co.th' }),
        hostname: '93.184.216.34',
        path: '/item/1',
        port: 443,
        rejectUnauthorized: true,
        servername: 's.shopee.co.th',
      }),
    );
    expect(request.end).toHaveBeenCalledTimes(1);
  });
});
