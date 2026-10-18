import sharp from 'sharp';

import { allowedLogoUrl, fetchShareLogo } from './share-logo';
import { OG_LOGO_SIZE } from './share-og-image';

async function png(width = 400, height = 300): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#EE4D2D' },
  })
    .png()
    .toBuffer();
}

function respondWith(body: BodyInit | null, init: ResponseInit = {}) {
  return jest.fn().mockResolvedValue(new Response(body, init));
}

describe('allowedLogoUrl', () => {
  const previous = process.env.R2_PUBLIC_BASE_URL;
  afterEach(() => {
    if (previous === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = previous;
  });

  it('given our media hosts or the Involve image CDN over https > then it may be fetched', () => {
    for (const url of [
      'https://media.gogocash.co/brands/a.png',
      'https://MEDIA-STAGING.gogocash.co/a.png',
      'https://cdn.gogocash.co/a.png',
      'https://img.involve.asia/a.png',
    ]) {
      expect(allowedLogoUrl(url)?.href).toBeDefined();
    }
  });

  it('given anything else > then it is refused before any request', () => {
    for (const url of [
      'http://media.gogocash.co/a.png',
      'https://media.gogocash.co:8443/a.png',
      'https://user:pw@media.gogocash.co/a.png',
      'https://media.gogocash.co.evil.example/a.png',
      'https://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      '1AbCdEfGhIjKlMnOp',
      '',
      null,
    ]) {
      expect(allowedLogoUrl(url)).toBeNull();
    }
  });

  it('given a configured R2 public origin > then that host is allowed too', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media.example.test';
    expect(allowedLogoUrl('https://media.example.test/a.png')).not.toBeNull();
  });
});

describe('fetchShareLogo', () => {
  it('given a raster logo > then it comes back as a square PNG on white, fetched without following redirects', async () => {
    const fetchImpl = respondWith(new Uint8Array(await png()), {
      headers: { 'content-type': 'image/png' },
    });
    const logo = await fetchShareLogo(
      'https://media.gogocash.co/a.png',
      fetchImpl,
    );

    expect(logo).not.toBeNull();
    const meta = await sharp(logo!).metadata();
    expect(meta).toMatchObject({
      format: 'png',
      width: OG_LOGO_SIZE,
      height: OG_LOGO_SIZE,
    });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init).toMatchObject({ redirect: 'error' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('given a host off the list > then nothing is fetched', async () => {
    const fetchImpl = jest.fn();
    await expect(
      fetchShareLogo('https://evil.example/a.png', fetchImpl),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('given an SVG > then it is refused rather than rendered', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
    await expect(
      fetchShareLogo('https://media.gogocash.co/a.svg', respondWith(svg)),
    ).resolves.toBeNull();
  });

  it('given an oversized, failed, broken or hung response > then there is simply no logo', async () => {
    const url = 'https://media.gogocash.co/a.png';
    await expect(
      fetchShareLogo(
        url,
        respondWith(new Uint8Array(await png()), {
          headers: { 'content-length': String(10 * 1024 * 1024) },
        }),
      ),
    ).resolves.toBeNull();
    await expect(
      fetchShareLogo(url, respondWith(new Uint8Array(3 * 1024 * 1024))),
    ).resolves.toBeNull();
    await expect(
      fetchShareLogo(url, respondWith('nope', { status: 404 })),
    ).resolves.toBeNull();
    await expect(
      fetchShareLogo(url, respondWith('not an image')),
    ).resolves.toBeNull();
    await expect(
      fetchShareLogo(url, jest.fn().mockRejectedValue(new Error('timeout'))),
    ).resolves.toBeNull();
  });
});
