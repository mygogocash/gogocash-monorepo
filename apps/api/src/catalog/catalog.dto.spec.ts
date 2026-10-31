import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateCatalogProductDto,
  CreateMediaUploadDto,
  UpdateCatalogProductDto,
  UpdateOrderStatusDto,
} from './dto/catalog.dto';

describe('catalog DTO validation', () => {
  it('rejects product payloads with invalid inventory and currency', async () => {
    const dto = plainToInstance(CreateCatalogProductDto, {
      title: 'Starter product',
      slug: 'starter-product',
      brand_id: '64b7f5f6f1f1f1f1f1f1f1f1',
      default_sku: 'starter',
      price_amount: 100,
      currency: 'thb',
      inventory_quantity: -1,
    });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['currency', 'inventory_quantity']),
    );
  });

  it('accepts a publishable product payload with scheduled dates', async () => {
    const dto = plainToInstance(CreateCatalogProductDto, {
      title: 'Starter product',
      slug: 'starter-product',
      brand_id: '64b7f5f6f1f1f1f1f1f1f1f1',
      default_sku: 'starter',
      price_amount: 100,
      currency: 'THB',
      inventory_quantity: 10,
      status: 'published',
      scheduled_start_at: '2026-06-24T00:00:00.000Z',
      images: ['https://cdn.gogocash.co/catalog/product/starter.webp'],
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('limits catalog media uploads to supported image content types and size', async () => {
    const dto = plainToInstance(CreateMediaUploadDto, {
      filename: 'bad.gif',
      content_type: 'image/gif',
      size_bytes: 9_000_000,
      folder: 'product',
    });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['content_type', 'size_bytes']),
    );
  });

  it('keeps admin order transitions in the fulfillment/refund set', async () => {
    const dto = plainToInstance(UpdateOrderStatusDto, { status: 'paid' });

    const errors = await validate(dto);

    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('status');
  });

  it('lets a product update carry the version it was read at as an ISO instant, or leave it out (#4369)', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const withVersion = plainToInstance(UpdateCatalogProductDto, {
      inventory_quantity: 9,
      expected_updated_at: '2026-10-30T01:00:00.000Z',
    });
    const withoutVersion = plainToInstance(UpdateCatalogProductDto, {
      inventory_quantity: 9,
    });
    const notADate = plainToInstance(UpdateCatalogProductDto, {
      inventory_quantity: 9,
      expected_updated_at: 'yesterday',
    });

    await expect(validate(withVersion, options)).resolves.toHaveLength(0);
    await expect(validate(withoutVersion, options)).resolves.toHaveLength(0);
    const errors = await validate(notADate, options);
    expect(errors.map((error) => error.property)).toEqual([
      'expected_updated_at',
    ]);
    // The words the #4380 mock answers for the same body.
    expect(errors[0].constraints).toEqual(
      expect.objectContaining({
        isIso8601: 'expected_updated_at must be a valid ISO 8601 date string',
      }),
    );
  });

  it('refuses a null, week, ordinal, offset or unanchored product version (#4369 pins)', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const refused = [
      null,
      '2026-W44',
      '2026-304',
      '2026-10-30 01:00:00.000Z',
      '2026-10-30T01:00:00Z',
      '2026-10-30T01:00:00+07:00',
      'x2026-10-30T01:00:00.000Zy',
    ];

    for (const expected_updated_at of refused) {
      const dto = plainToInstance(UpdateCatalogProductDto, {
        inventory_quantity: 9,
        expected_updated_at,
      });
      const errors = await validate(dto, options);
      expect({
        expected_updated_at,
        properties: errors.map((error) => error.property),
      }).toEqual({
        expected_updated_at,
        properties: ['expected_updated_at'],
      });
    }
  });
});
