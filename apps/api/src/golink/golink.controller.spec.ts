import { ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { GolinkController } from './golink.controller';

const PREVIEW = {
  title: 'Serum',
  imageUrl: null,
  description: null,
  price: '199 THB',
  resolvedUrl: 'https://shopee.co.th/opaanlp/1/2',
};

function build() {
  const preview = jest.fn(async () => PREVIEW);
  const resolve = jest.fn(async () => ({
    status: 'matched' as const,
    reason: 'catalog_match' as const,
    brand_token: 'shopee',
    was_short_link: false,
    destination_url: 'https://shopee.co.th/',
    offer: { _id: 'offer-shopee', isXtra: false },
  }));
  const controller = new GolinkController(
    { preview } as never,
    { resolve } as never,
  );
  return { controller, preview, resolve };
}

describe('GolinkController.preview', () => {
  it('keeps the Open Graph-only response when resolve is not requested', async () => {
    const { controller, resolve } = build();
    await expect(
      controller.preview({ url: 'https://shopee.co.th/' }),
    ).resolves.toEqual(PREVIEW);
    await expect(
      controller.preview({ url: 'https://shopee.co.th/', resolve: false }),
    ).resolves.toEqual(PREVIEW);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('adds the server decision on opt-in, sharing one preview walk', async () => {
    const { controller, preview, resolve } = build();
    const body = await controller.preview({
      url: 'https://shopee.co.th/',
      resolve: true,
      country: 'TH',
    });
    expect(body).toEqual({
      ...PREVIEW,
      decision: expect.objectContaining({ status: 'matched' }),
    });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith('https://shopee.co.th/', {
      country: 'TH',
      preview: expect.any(Promise),
    });
  });

  it('returns decision: null when the resolver failed', async () => {
    const { controller, resolve } = build();
    resolve.mockResolvedValueOnce(null as never);
    await expect(
      controller.preview({ url: 'https://shopee.co.th/', resolve: true }),
    ).resolves.toEqual({ ...PREVIEW, decision: null });
  });
});

describe('GolinkPreviewDto validation', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metatype = Reflect.getMetadata(
    'design:paramtypes',
    GolinkController.prototype,
    'preview',
  )[0];
  const validate = (value: unknown) =>
    pipe.transform(value, { type: 'body', metatype });

  it('accepts the opt-in fields', async () => {
    await expect(
      validate({ url: 'https://shopee.co.th/', resolve: true, country: 'TH' }),
    ).resolves.toMatchObject({ resolve: true, country: 'TH' });
  });

  it.each([
    { url: 'https://shopee.co.th/', resolve: 'yes' },
    { url: 'https://shopee.co.th/', country: 'Thailand' },
    { url: 'https://shopee.co.th/', country: '$ne' },
    { url: 'https://shopee.co.th/', extra: 1 },
    { url: 'not a url', resolve: true },
  ])('rejects %j', async (value) => {
    await expect(validate(value)).rejects.toThrow();
  });
});
