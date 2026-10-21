import { ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from 'src/legal-documents/terms-access.decorator';

import {
  GOLINK_PREVIEW_MAX_URL_LENGTH,
  GolinkController,
} from './golink.controller';
import { GoLinkPreviewSignInGuard } from './golink-preview-sign-in.guard';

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

// #2587 — founder decision 2026-10-03: paste-to-resolve requires sign-in,
// enforced while GOLINK_PREVIEW_REQUIRE_SIGNIN=1 (behaviour proven over HTTP in
// golink-preview-sign-in.http.spec.ts).
describe('GolinkController.preview guards', () => {
  const handler = GolinkController.prototype.preview;

  it('runs the flag-conditional member gate, then the rate limit', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      GoLinkPreviewSignInGuard,
      RateLimitGuard,
    ]);
    // The member guards are delegated to inside the gate, never attached
    // directly: attached, they would 401 every installed native build that
    // sends no token, whatever the flag says.
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).not.toContain(
      FirebaseAuthGuard,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).not.toContain(
      TermsAcceptanceGuard,
    );
    // Optional auth would let a guest through with the flag on.
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).not.toContain(
      OptionalFirebaseAuthGuard,
    );
  });

  it('is a read: a member who still owes the new Terms can resolve a link', () => {
    // The mint (InvolveController) stays current_required, so the Terms gate
    // still stops the click-out; resolving a paste writes nothing.
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, handler)).toBe('essential');
  });

  it('keeps the existing 30/min rate limit', () => {
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 30,
    });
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
    // #2587 port — shape checks on the member-pasted link.
    { url: 'ftp://shopee.co.th/x' },
    { url: 'javascript:alert(1)' },
    { url: 'shopee.co.th/product/1' },
    { url: 'https://user:pass@shopee.co.th/product/1' },
    { url: 'https://user@shopee.co.th/product/1', resolve: true },
    { url: 123 },
  ])('rejects %j', async (value) => {
    await expect(validate(value)).rejects.toThrow();
  });

  it('accepts a link at the length bound and rejects one character more', async () => {
    const base = 'https://shopee.co.th/';
    const url = `${base}${'a'.repeat(GOLINK_PREVIEW_MAX_URL_LENGTH - base.length)}`;
    expect(url).toHaveLength(GOLINK_PREVIEW_MAX_URL_LENGTH);
    await expect(validate({ url })).resolves.toMatchObject({ url });
    await expect(validate({ url: `${url}a` })).rejects.toThrow();
  });
});
