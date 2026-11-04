import 'reflect-metadata';
import {
  Body,
  Controller,
  INestApplication,
  Patch,
  Post,
  Param,
  UploadedFiles,
  UseInterceptors,
  ValidationPipe,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { RejectOfferDto, UpdateOfferAdminDto } from './update-admin.dto';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';

@Controller('offer-test')
class OfferValidationController {
  @Post('offer/:id/reject')
  rejectOffer(@Body() body: RejectOfferDto) {
    return body;
  }

  @Patch('update-offer/:id')
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'logo_desktop', maxCount: 1 },
      { name: 'logo_mobile', maxCount: 1 },
      { name: 'banner', maxCount: 1 },
      { name: 'logo_circle', maxCount: 1 },
      { name: 'banner_mobile', maxCount: 1 },
    ]),
  )
  updateOffer(
    @Param('id') id: string,
    @Body() body: UpdateOfferAdminDto,
    @UploadedFiles()
    files: {
      logo_circle?: Express.Multer.File[];
    },
  ) {
    return { ok: true, id, body, hasLogo: Boolean(files?.logo_circle?.[0]) };
  }
}

describe('UpdateOfferAdminDto validation (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OfferValidationController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([{}, { reason: '' }, { reason: 123 }])(
    'rejects an invalid offer rejection body: %j',
    async (body) => {
      await request(app.getHttpServer())
        .post('/offer-test/offer/draft/reject')
        .send(body)
        .expect(400);
    },
  );

  it('accepts the reason submitted by the pending-brand review form', async () => {
    await request(app.getHttpServer())
      .post('/offer-test/offer/draft/reject')
      .send({ reason: 'Not suitable for this market' })
      .expect(201)
      .expect({ reason: 'Not suitable for this market' });
  });

  it('given brand-info multipart fields > then accepts disabled=false and extra_store=true as strings', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('offer_name_display', 'Shopee')
      .field('lookup_value', 'shopee_th')
      .field('disabled', 'false')
      .field('extra_store', 'true')
      .field('merchant_domains', 'shopee.co.th, seller.shopee.co.th')
      .field(
        'offer_display_tags',
        JSON.stringify({
          brand_category_enabled: true,
          brand_category_label: 'Shopping',
          extra_cashback_tag: true,
        }),
      );

    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(response.body.body.offer_name_display).toBe('Shopee');
    expect(response.body.body.lookup_value).toBe('shopee_th');
    expect(response.body.body.disabled).toBe('false');
    expect(response.body.body.extra_store).toBe('true');
    expect(response.body.body.merchant_domains).toBe(
      'shopee.co.th, seller.shopee.co.th',
    );
    expect(response.body.body.offer_display_tags).toBe(
      JSON.stringify({
        brand_category_enabled: true,
        brand_category_label: 'Shopping',
        extra_cashback_tag: true,
      }),
    );
  });

  it('given a Shop now page or an empty value > then the whitelist accepts both (#3054)', async () => {
    for (const value of [
      'https://shop.tiktok.com/view/product/1729384756102938475',
      '',
    ]) {
      const response = await request(app.getHttpServer())
        .patch('/offer-test/update-offer/offer-1')
        .field('shop_now_url', value);

      expect(response.status).toBe(200);
      expect(response.body.body.shop_now_url).toBe(value);
    }
  });

  it('given a Shop now page longer than a mint accepts > then rejects it on the length cap (#3054)', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field(
        'shop_now_url',
        `https://shop.tiktok.com/view/product/1?pad=${'x'.repeat(2048)}`,
      );

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain(
      'shorter than or equal to 2048',
    );
  });

  it('given tracking-period multipart fields > then accepts manual mode with day counts arriving as strings', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('tracking_period_mode', 'manual')
      .field('tracking_days', '21')
      .field('confirm_days', '45');

    expect(response.status).toBe(200);
    expect(response.body.body.tracking_period_mode).toBe('manual');
    expect(response.body.body.tracking_days).toBe('21');
    expect(response.body.body.confirm_days).toBe('45');
  });

  it('given tracking_period_mode=weekly > then validation rejects with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('tracking_period_mode', 'weekly');

    expect(response.status).toBe(400);
  });

  it('given flow_type=two_step with step subtitles > then they pass validation', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('flow_type', 'two_step')
      .field('tracking_subtitle', 'after the return window closes')
      .field('confirm_subtitle', 'once the store approves');

    expect(response.status).toBe(200);
    expect(response.body.body.flow_type).toBe('two_step');
    expect(response.body.body.tracking_subtitle).toBe(
      'after the return window closes',
    );
    expect(response.body.body.confirm_subtitle).toBe('once the store approves');
  });

  it('given flow_type=four_step > then validation rejects with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('flow_type', 'four_step');

    expect(response.status).toBe(400);
  });

  // #4365: the upsize Max cap carries a currency; trimmed, three characters.
  it('given an upsize Max cap currency > then it passes trimmed', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('upsize_max_cap', '500')
      .field('upsize_max_cap_currency', ' thb ');

    expect(response.status).toBe(200);
    expect(response.body.body.upsize_max_cap_currency).toBe('thb');
  });

  it('given an upsize Max cap currency longer than a code > then rejects it with the currency words', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('upsize_max_cap_currency', 'Thai baht');

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain(
      'Pick a currency for the upsize Max cap, e.g. THB.',
    );
  });

  // #4969 (BE-26 fee): the program's GoGoCash fee mode rides the Cashback save.
  it.each(['auto', 'manual'])(
    'given the GoGoCash fee mode %s > then it passes as sent',
    async (mode) => {
      const response = await request(app.getHttpServer())
        .patch('/offer-test/update-offer/offer-1')
        .field('commission_store', '3')
        .field('fee_mode', mode);

      expect(response.status).toBe(200);
      expect(response.body.body.fee_mode).toBe(mode);
    },
  );

  it.each(['Manual', 'percent', '', 'auto,manual'])(
    'given the GoGoCash fee mode %j > then validation rejects it with 400',
    async (mode) => {
      const response = await request(app.getHttpServer())
        .patch('/offer-test/update-offer/offer-1')
        .field('fee_mode', mode);

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).toContain('fee_mode');
    },
  );

  // #4969 review round 1, finding 2: a JSON client can send null, which a
  // stored mode would read as Auto. Only an absent mode leaves it alone.
  it.each([null, 7, true])(
    'given a JSON GoGoCash fee mode of %j > then validation rejects it with 400',
    async (mode) => {
      const response = await request(app.getHttpServer())
        .patch('/offer-test/update-offer/offer-1')
        .send({ commission_store: '3', fee_mode: mode });

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).toContain('fee_mode');
    },
  );

  it('given a JSON save with no GoGoCash fee mode > then it passes with no mode', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .send({ commission_store: '3' });

    expect(response.status).toBe(200);
    expect(response.body.body).not.toHaveProperty('fee_mode');
  });

  it('given an oversized tracking_subtitle > then validation rejects with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('tracking_subtitle', 'x'.repeat(201));

    expect(response.status).toBe(400);
  });

  it('given terms-and-conditions multipart fields > then policy/custom terms/note pass validation', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('policy_category_id', '68345f00aa11bb22cc33dd99')
      .field('custom_terms', '1. Custom term\n2. No stacking')
      .field('note_to_user', 'Flash sale this week only.');

    expect(response.status).toBe(200);
    expect(response.body.body.policy_category_id).toBe(
      '68345f00aa11bb22cc33dd99',
    );
    expect(response.body.body.custom_terms).toBe(
      '1. Custom term\n2. No stacking',
    );
    expect(response.body.body.note_to_user).toBe('Flash sale this week only.');
  });

  it('given an oversized note_to_user > then validation rejects with 400 (stored-DoS guard)', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('note_to_user', 'x'.repeat(2_001));

    expect(response.status).toBe(400);
  });

  // #428 / #429 — Cashback Management always PATCHes these multipart keys; with
  // forbidNonWhitelisted they used to 400 the whole save (commission + rows).
  it('given cashback multipart product_types + all_product_types > then validation accepts', async () => {
    const productTypes = JSON.stringify([
      {
        name: 'Fashion',
        pay_in: 'cashback',
        commission_info: '5.6',
        amount: null,
        currency: '',
        deeplink: '',
        description: '',
      },
    ]);
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('commission_store', '5.6')
      .field('max_cap', '100')
      .field('all_product_types', 'false')
      .field('product_types', productTypes);

    expect(response.status).toBe(200);
    expect(response.body.body.commission_store).toBe('5.6');
    expect(response.body.body.max_cap).toBe('100');
    expect(response.body.body.all_product_types).toBe('false');
    expect(response.body.body.product_types).toBe(productTypes);
  });

  it('given all-products cashback save (empty product_types) > then validation accepts', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('commission_store', '3')
      .field('max_cap', '0')
      .field('all_product_types', 'true')
      .field('product_types', '[]');

    expect(response.status).toBe(200);
    expect(response.body.body.all_product_types).toBe('true');
    expect(response.body.body.product_types).toBe('[]');
  });

  // #2837 slice 1: a negative Max cap is refused at the DTO. 0, blank,
  // 'undefined' and '12.5' keep their meaning and pass through as strings.
  it.each([
    ['max_cap', '-5'],
    ['max_cap', '-0.01'],
    ['max_cap', ' -5 '],
    ['upsize_max_cap', '-1'],
  ])(
    'given a negative multipart %s = %j > then validation rejects with 400',
    async (field, value) => {
      const response = await request(app.getHttpServer())
        .patch('/offer-test/update-offer/offer-1')
        .field(field, value);

      expect(response.status).toBe(400);
      expect(response.body.message).toContain(`${field} cannot be negative`);
    },
  );

  it('given a negative max_cap in a JSON body > then validation rejects with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .send({ max_cap: -5 });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('max_cap cannot be negative');
  });

  it.each([
    ['max_cap', ''],
    ['max_cap', 'undefined'],
    ['max_cap', '12.5'],
    ['upsize_max_cap', ''],
    ['upsize_max_cap', '0'],
  ])(
    'given %s = %j > then validation accepts and echoes the string unchanged',
    async (field, value) => {
      const response = await request(app.getHttpServer())
        .patch('/offer-test/update-offer/offer-1')
        .field(field, value);

      expect(response.status).toBe(200);
      expect(response.body.body[field]).toBe(value);
    },
  );

  it('given competitor_rates JSON > then the DTO whitelist accepts the field', async () => {
    const competitorRates = JSON.stringify([
      {
        platform: 'shopback',
        net_rate_percent: 8,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ]);
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('competitor_rates', competitorRates);

    expect(response.status).toBe(200);
    expect(response.body.body.competitor_rates).toBe(competitorRates);
  });

  // DTO only validates string presence; controller require* throws on bad JSON.
  // Here we pin that a garbage string is still whitelisted (not forbidNonWhitelisted).
  it('given a non-JSON product_types string > then DTO whitelist still accepts the field', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('product_types', 'not-json');

    expect(response.status).toBe(200);
    expect(response.body.body.product_types).toBe('not-json');
  });

  it('given a javascript: tracking_link > then validation rejects with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('tracking_link', 'javascript:alert(1)');

    expect(response.status).toBe(400);
  });

  it('given a relative tracking_link > then validation rejects with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('tracking_link', '/relative/path');

    expect(response.status).toBe(400);
  });

  it('given an https tracking_link > then validation accepts', async () => {
    const response = await request(app.getHttpServer())
      .patch('/offer-test/update-offer/offer-1')
      .field('tracking_link', 'https://invol.co/aff_m?offer_id=1');

    expect(response.status).toBe(200);
    expect(response.body.body.tracking_link).toBe(
      'https://invol.co/aff_m?offer_id=1',
    );
  });
});
