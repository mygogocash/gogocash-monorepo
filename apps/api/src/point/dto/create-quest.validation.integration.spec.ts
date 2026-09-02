import 'reflect-metadata';
import {
  Body,
  Controller,
  INestApplication,
  Patch,
  Post,
  UploadedFiles,
  UseInterceptors,
  ValidationPipe,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import {
  CreateQuestDto,
  UpdateQuestCampaignDto,
  UpdateQuestTasksDto,
} from './create-quest.dto';

const QUEST_BANNER_FIELDS = [
  { name: 'banner_en', maxCount: 1 },
  { name: 'banner_th', maxCount: 1 },
  { name: 'sub_banner_en', maxCount: 1 },
  { name: 'sub_banner_th', maxCount: 1 },
];

@Controller('quest-validation-test')
class QuestValidationController {
  @Post()
  @UseInterceptors(FileFieldsInterceptor(QUEST_BANNER_FIELDS))
  createQuest(
    @Body() body: CreateQuestDto,
    @UploadedFiles()
    files: Record<string, Express.Multer.File[]>,
  ) {
    return {
      body,
      uploadedFields: Object.keys(files).sort(),
    };
  }

  @Patch('tasks')
  updateQuestTasks(@Body() body: UpdateQuestTasksDto) {
    return body;
  }

  @Patch('campaign')
  @UseInterceptors(FileFieldsInterceptor(QUEST_BANNER_FIELDS))
  updateQuestCampaign(
    @Body() body: UpdateQuestCampaignDto,
    @UploadedFiles()
    files: Record<string, Express.Multer.File[]>,
  ) {
    return {
      body,
      uploadedFields: Object.keys(files).sort(),
    };
  }
}

describe('CreateQuestDto multipart validation (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [QuestValidationController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts all four file-backed banner fields without requiring duplicate body strings', async () => {
    let pending = request(app.getHttpServer())
      .post('/quest-validation-test')
      .field('request_key', 'quest-media:validation-test')
      .field('campaign_revision', '0')
      .field('expected_config_revision', '0')
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '');

    for (const field of QUEST_BANNER_FIELDS) {
      pending = pending.attach(field.name, Buffer.from(`fake-${field.name}`), {
        filename: `${field.name}.png`,
        contentType: 'image/png',
      });
    }

    const response = await pending;

    expect(response.status).toBe(201);
    expect(response.body.uploadedFields).toEqual([
      'banner_en',
      'banner_th',
      'sub_banner_en',
      'sub_banner_th',
    ]);
    expect(response.body.body).toMatchObject({
      request_key: 'quest-media:validation-test',
      campaign_revision: 0,
      expected_config_revision: 0,
    });
  });

  /**
   * The Facebook page, Facebook post and LINE link are OPTIONAL: the Quest
   * schema stores them as `required: false`, the admin form marks none of them
   * with an asterisk, and a quest saves perfectly well without any of them.
   *
   * The request contract disagreed. `@IsString()` with no `@IsOptional()`
   * demands the FIELD BE PRESENT, so a body that simply left them out was
   * refused with "facebook_post must be a string". That is exactly what the
   * operator saw on 31 August: the multipart body arrived empty, and these
   * three were named in the wall of errors as though they were required.
   *
   * Fixing the multipart parsing stopped the wall, but left this contract
   * mismatch behind — any client that omits an empty optional field would
   * still be refused for no reason the operator could act on.
   */
  it('given a body that omits the optional social links > then it is accepted', async () => {
    const response = await request(app.getHttpServer())
      .post('/quest-validation-test')
      .field('request_key', 'quest-media:optional-social-links')
      .field('campaign_revision', '0')
      .field('expected_config_revision', '0')
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z');

    expect(response.status).toBe(201);
    expect(response.body.body).toMatchObject({
      request_key: 'quest-media:optional-social-links',
    });
  });

  it('given an edit body that omits them > then it is accepted too', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/campaign')
      .field('request_key', 'quest-media:optional-social-links-edit')
      .field('campaign_revision', '1')
      .field('expected_config_revision', '1')
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z');

    expect(response.status).toBe(200);
  });

  it('given they are sent as empty strings > then that still works', async () => {
    // The admin form sends '' rather than omitting, and must keep working —
    // making a field optional must not make the present-but-empty case fail.
    const response = await request(app.getHttpServer())
      .post('/quest-validation-test')
      .field('request_key', 'quest-media:empty-social-links')
      .field('campaign_revision', '0')
      .field('expected_config_revision', '0')
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '');

    expect(response.status).toBe(201);
    expect(response.body.body).toMatchObject({
      facebook_post: '',
      facebook_page: '',
      line: '',
    });
  });

  it('rejects legacy banner strings so they cannot prove an upload', async () => {
    const response = await request(app.getHttpServer())
      .post('/quest-validation-test')
      .field('request_key', 'quest-media:body-string-test')
      .field('campaign_revision', '0')
      .field('expected_config_revision', '0')
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '')
      .field('banner_en', 'https://untrusted.example/banner.png');

    expect(response.status).toBe(400);
    expect(response.body.message).toContain(
      'property banner_en should not exist',
    );
    expect(response.body.message).not.toContain('banner_en must be a string');
  });

  it('accepts an edit body with a partial banner replacement', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/campaign')
      .field('request_key', 'quest-media:update-validation')
      .field('campaign_revision', '3')
      .field('expected_config_revision', '7')
      .field('qa_marker', 'quest-media-qa:update-validation')
      .field('qa_cleanup_nonce', 'n'.repeat(32))
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '')
      .attach('banner_th', Buffer.from('replacement-banner-th'), {
        filename: 'banner-th.png',
        contentType: 'image/png',
      });

    expect(response.status).toBe(200);
    expect(response.body.uploadedFields).toEqual(['banner_th']);
    expect(response.body.body).toMatchObject({
      request_key: 'quest-media:update-validation',
      campaign_revision: 3,
      expected_config_revision: 7,
      qa_marker: 'quest-media-qa:update-validation',
      qa_cleanup_nonce: 'n'.repeat(32),
    });
  });

  it('rejects a body-owned quest id on the edit contract', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/campaign')
      .field('_id', '6942b79d7b9f8214ada6eed5')
      .field('request_key', 'quest-media:update-validation')
      .field('campaign_revision', '3')
      .field('expected_config_revision', '7')
      .field('start_date', '2026-07-20T02:00:00.000Z')
      .field('end_date', '2026-07-31T15:00:00.000Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '');

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('property _id should not exist');
  });
});

describe('UpdateQuestTasksDto discriminated validation (integration)', () => {
  let app: INestApplication;

  const questConfig = {
    reward_model: 'task_v2',
    expected_config_revision: 0,
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all' },
    reward_caps: {
      max_awards_per_user: 1,
      max_referrals_per_user: null,
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [QuestValidationController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    [
      'brand_purchase',
      {
        task_type: 'brand_purchase',
        offer: '6942b79d7b9f8214ada6eed5',
        points: 50,
        enabled: true,
        wording_en: 'Shop with this brand',
        wording_th: 'ช้อปกับแบรนด์นี้',
        notes: '',
      },
    ],
    [
      'friend_referral',
      {
        task_type: 'friend_referral',
        completion_rule: 'account_created',
        points: 75,
        enabled: true,
        wording_en: 'Invite a friend',
        wording_th: 'ชวนเพื่อน',
        notes: '',
      },
    ],
    [
      'spend_target',
      {
        task_type: 'spend_target',
        spend_scope: 'any_shop_via_ggc',
        target_thb_minor: 150_000,
        points: 100,
        enabled: true,
        wording_en: 'Spend THB 1,500',
        wording_th: 'ใช้จ่าย 1,500 บาท',
        notes: '',
      },
    ],
  ])('accepts the %s variant with only its own fields', async (_, task) => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/tasks')
      .send({ ...questConfig, tasks: [task] });

    expect(response.status).toBe(200);
    expect(response.body.tasks).toEqual([task]);
  });

  it.each([
    [
      'brand_purchase with a client-owned provider id',
      {
        task_type: 'brand_purchase',
        offer: '6942b79d7b9f8214ada6eed5',
        offer_id: 803,
        points: 50,
      },
      'tasks.0.property offer_id should not exist',
    ],
    [
      'friend_referral with a brand field',
      {
        task_type: 'friend_referral',
        completion_rule: 'account_created',
        offer: '6942b79d7b9f8214ada6eed5',
        points: 50,
      },
      'tasks.0.property offer should not exist',
    ],
    [
      'spend_target with a referral rule',
      {
        task_type: 'spend_target',
        spend_scope: 'any_shop_via_ggc',
        target_thb_minor: 100_000,
        completion_rule: 'account_created',
        points: 50,
      },
      'tasks.0.property completion_rule should not exist',
    ],
  ])('rejects %s', async (_, task, message) => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/tasks')
      .send({ ...questConfig, tasks: [task] });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain(message);
  });

  it('rejects membership-tier audience without at least one tier', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/tasks')
      .send({
        ...questConfig,
        audience: { kind: 'membership_tiers', tier_ids: [] },
        tasks: [],
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain(
      'audience.tier_ids must contain at least 1 elements',
    );
  });

  it('rejects membership-tier audience values that are not canonical Mongo ids', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/tasks')
      .send({
        ...questConfig,
        audience: {
          kind: 'membership_tiers',
          tier_ids: ['gogopass', '6942b79d7b9f8214ada6eed5'],
        },
        tasks: [],
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain(
      'audience.each value in tier_ids must be a mongodb id',
    );
  });
  /**
   * The admin campaign form sends `name` whenever the quest has one, and
   * PointService reads it on this exact route ("Only written when the request
   * carries one, so an older admin build that does not send the field cannot
   * blank an existing name"). UpdateQuestCampaignDto omitted it from its
   * PickType list, and the global pipe runs forbidNonWhitelisted, so every
   * edit of a NAMED quest failed with "property name should not exist" —
   * the operator could never save a renamed or already-named campaign.
   */
  it('given an edit body carrying the quest name > then it is accepted rather than rejected as an unknown property', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/campaign')
      .field('request_key', 'quest-media:update-name')
      .field('campaign_revision', '3')
      .field('expected_config_revision', '7')
      .field('name', 'GGQ September 2026')
      .field('start_date', '2026-09-01T00:00:00.000Z')
      .field('end_date', '2026-09-30T16:59:59.999Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '');

    expect(response.body.message ?? []).not.toContain(
      'property name should not exist',
    );
    expect(response.status).toBe(200);
    expect(response.body.body).toMatchObject({
      name: 'GGQ September 2026',
    });
  });

  /**
   * The same trap as `name`, twice over.
   *
   * The admin form sends `quest_type` for a sponsor quest and the card lines
   * whenever the boxes have content, so with either omitted from the PickType
   * list `forbidNonWhitelisted` refuses every edit of a sponsor quest and
   * every edit that touches the card copy.
   *
   * `quest_type` is accepted here and then IGNORED by the service on an edit —
   * the kind is fixed at creation. Tolerating it beats refusing it: an admin
   * build that sends the field it was given must not be unable to save.
   */
  it('given an edit body carrying the quest kind and card lines > then it is accepted', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/campaign')
      .field('request_key', 'quest-media:update-sponsor')
      .field('campaign_revision', '3')
      .field('expected_config_revision', '7')
      .field('quest_type', 'sponsor')
      .field('description_en', "Shop at Lotus's and win")
      .field('description_th', 'ช้อปที่โลตัสแล้วลุ้นรางวัล')
      .field('start_date', '2026-09-01T00:00:00.000Z')
      .field('end_date', '2026-09-30T16:59:59.999Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '');

    expect(response.body.message ?? []).toEqual([]);
    expect(response.status).toBe(200);
    expect(response.body.body).toMatchObject({
      quest_type: 'sponsor',
      description_en: "Shop at Lotus's and win",
    });
  });

  it('given a card line over 160 characters > then it is refused', async () => {
    const response = await request(app.getHttpServer())
      .patch('/quest-validation-test/campaign')
      .field('request_key', 'quest-media:update-long')
      .field('campaign_revision', '3')
      .field('expected_config_revision', '7')
      .field('description_en', 'x'.repeat(161))
      .field('start_date', '2026-09-01T00:00:00.000Z')
      .field('end_date', '2026-09-30T16:59:59.999Z')
      .field('facebook_post', '')
      .field('facebook_page', '')
      .field('line', '');

    expect(response.status).toBe(400);
  });
});
