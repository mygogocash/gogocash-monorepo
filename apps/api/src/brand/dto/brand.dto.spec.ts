import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import {
  CreateAffiliateIntegrationDto,
  UpdateAffiliateIntegrationDto,
  UpsertBrandRouteDto,
} from './affiliate-integration.dto';
import {
  ReviewAffiliateProductImportDto,
  StageAffiliateProductImportDto,
} from './affiliate-product-import.dto';
import { CreateBrandDto } from './create-brand.dto';

/**
 * Brand-first affiliate ownership (#1341) introduced these write DTOs as the
 * admin/API seam for catalog media, tracking links, and commission knobs.
 * Undecorated fields would silently disappear under `whitelist: true`, and a
 * loose enum/URL gate would let unsafe tracking destinations reach the
 * service-layer assert. Pin the global pipe contract the same way
 * LoginAdminDto / MobileAuthHandoffDto do.
 */
describe('CreateBrandDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: CreateBrandDto,
    data: '',
  };

  it('accepts a minimal brand create payload', async () => {
    const dto = plainToInstance(CreateBrandDto, { brand_name: 'Apple' });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves decorated fields through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      {
        brand_name: 'Apple',
        brand_slug: 'apple',
        is_global: true,
        shop_status: 'draft',
        support_email: 'support@example.com',
      },
      metadata,
    )) as CreateBrandDto;

    expect(transformed).toMatchObject({
      brand_name: 'Apple',
      brand_slug: 'apple',
      is_global: true,
      shop_status: 'draft',
      support_email: 'support@example.com',
    });
  });

  it('coerces multipart string booleans and JSON category arrays', async () => {
    const transformed = (await pipe.transform(
      {
        brand_name: 'Apple',
        is_global: 'true',
        shop_visible: 'false',
        categories: '["Electronics","Phones"]',
      },
      metadata,
    )) as CreateBrandDto;

    expect(transformed.is_global).toBe(true);
    expect(transformed.shop_visible).toBe(false);
    expect(transformed.categories).toEqual(['Electronics', 'Phones']);
  });

  it('rejects an empty brand_name', async () => {
    const dto = plainToInstance(CreateBrandDto, { brand_name: '' });
    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ property: 'brand_name' }),
      ]),
    );
  });

  it('rejects an unknown property under forbidNonWhitelisted', async () => {
    await expect(
      pipe.transform(
        { brand_name: 'Apple', offer_id: 77, tracking_link: 'https://x.test' },
        metadata,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('CreateAffiliateIntegrationDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: CreateAffiliateIntegrationDto,
    data: '',
  };

  const valid = {
    source: 'involve',
    sync_mode: 'manual',
    tracking_link: 'https://invol.co/aff_m?offer_id=1',
    countries: ['Thailand'],
    priority: 10,
    commission_store: 5,
    max_cap: 100,
  };

  it('accepts a well-formed manual integration attach', async () => {
    const dto = plainToInstance(CreateAffiliateIntegrationDto, valid);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('accepts Impact as an affiliate integration source', async () => {
    const dto = plainToInstance(CreateAffiliateIntegrationDto, {
      source: 'impact',
      sync_mode: 'manual',
      tracking_link: 'https://1.envato.market/c/6999675/298927/4662',
      countries: ['Thailand'],
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves commercial knobs through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      { ...valid },
      metadata,
    )) as CreateAffiliateIntegrationDto;

    expect(transformed).toMatchObject(valid);
  });

  it.each([
    ['unknown source', { source: 'partner_x' }],
    ['unknown sync_mode', { sync_mode: 'auto' }],
    // require_tld:false still accepts bare host-like tokens; pin a scheme that
    // IsUrl rejects so the decorator stays load-bearing for unsafe destinations.
    ['javascript tracking_link', { tracking_link: 'javascript:alert(1)' }],
    ['negative commission', { commission_store: -1 }],
    ['negative max_cap', { max_cap: -5 }],
    ['non-objectid integration_id', { integration_id: 'offer-77' }],
  ])('rejects %s', async (_name, override) => {
    const dto = plainToInstance(CreateAffiliateIntegrationDto, {
      ...valid,
      ...override,
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects an unknown property under forbidNonWhitelisted', async () => {
    await expect(
      pipe.transform(
        { ...valid, logo: 'https://partner.example/logo.png' },
        metadata,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('UpdateAffiliateIntegrationDto (#3825)', () => {
  // `null` is not "left out": @IsOptional skipped it, so null reached the
  // service as a value and passed for both fields. Each must reject null.
  it.each([
    ['partner_availability', { partner_availability: null }],
    ['commission_store', { commission_store: null }],
  ])('rejects null %s', async (property, body) => {
    const dto = plainToInstance(UpdateAffiliateIntegrationDto, body);
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toEqual([property]);
  });

  it('accepts both fields left out', async () => {
    const dto = plainToInstance(UpdateAffiliateIntegrationDto, {});
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('accepts a real partner_availability and commission_store', async () => {
    const dto = plainToInstance(UpdateAffiliateIntegrationDto, {
      partner_availability: 'available',
      commission_store: 2.8,
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });
});

describe('UpsertBrandRouteDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: UpsertBrandRouteDto,
    data: '',
  };

  const valid = {
    integration_id: '507f1f77bcf86cd799439011',
    country: 'Thailand',
    priority: 0,
    enabled: true,
  };

  it('accepts a well-formed route upsert', async () => {
    const dto = plainToInstance(UpsertBrandRouteDto, valid);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves route fields through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      { ...valid },
      metadata,
    )) as UpsertBrandRouteDto;

    expect(transformed).toMatchObject(valid);
  });

  it('rejects a negative priority', async () => {
    const dto = plainToInstance(UpsertBrandRouteDto, {
      ...valid,
      priority: -1,
    });
    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ property: 'priority' }),
      ]),
    );
  });
});

describe('StageAffiliateProductImportDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: StageAffiliateProductImportDto,
    data: '',
  };

  const valid = {
    integration_id: '507f1f77bcf86cd799439011',
    external_product_id: 'sku-100',
    partner_title: 'Partner SKU',
    destination_url: 'https://merchant.example/p/100',
    partner_price_amount: 199,
  };

  it('accepts a staged partner product candidate', async () => {
    const dto = plainToInstance(StageAffiliateProductImportDto, valid);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves staging fields through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      { ...valid },
      metadata,
    )) as StageAffiliateProductImportDto;

    expect(transformed).toMatchObject(valid);
  });

  it('rejects a non-url destination', async () => {
    const dto = plainToInstance(StageAffiliateProductImportDto, {
      ...valid,
      destination_url: 'javascript:alert(1)',
    });
    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ property: 'destination_url' }),
      ]),
    );
  });
});

describe('ReviewAffiliateProductImportDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: ReviewAffiliateProductImportDto,
    data: '',
  };

  const approved = {
    action: 'approve',
    catalog_product: {
      title: 'GoGo SKU',
      slug: 'gogo-sku',
      default_sku: 'GGC-100',
      price_amount: 250,
      currency: 'THB',
      inventory_quantity: 3,
    },
  };

  it('accepts an approve payload with nested GoGo-owned product fields', async () => {
    const dto = plainToInstance(ReviewAffiliateProductImportDto, approved);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves nested catalog_product through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      { ...approved },
      metadata,
    )) as ReviewAffiliateProductImportDto;

    expect(transformed.action).toBe('approve');
    expect(transformed.catalog_product).toMatchObject(approved.catalog_product);
  });

  it('rejects approve with a negative nested price', async () => {
    const dto = plainToInstance(ReviewAffiliateProductImportDto, {
      action: 'approve',
      catalog_product: {
        ...approved.catalog_product,
        price_amount: -1,
      },
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects an unknown review action', async () => {
    const dto = plainToInstance(ReviewAffiliateProductImportDto, {
      action: 'defer',
    });
    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ property: 'action' })]),
    );
  });
});
