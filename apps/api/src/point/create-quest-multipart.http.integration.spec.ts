import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestAdminService } from './quest-admin.service';
import { QuestLeaderboardService } from './quest-leaderboard.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { TasksService } from './tasksService';

/**
 * `POST /point/create-quest` is reached only as `multipart/form-data`: the admin
 * campaign form sends every field plus up to six banner files in one FormData
 * body (`buildQuestCampaignFormData`). Multipart is not parsed by the JSON body
 * parser — a route that reads it needs a Multer interceptor, exactly as
 * `PATCH admin-quest/:id/campaign` and `POST admin-create-point` already
 * declare. Without one the handler's `@Body()` is `{}` and every required field
 * on `CreateQuestDto` fails at once, so the operator sees a wall of
 * "must be a string / must be a Date instance" and no quest is ever created.
 *
 * The existing `dto/create-quest.validation.integration.spec.ts` cannot catch
 * that: it mounts its own stand-in controller and applies the interceptor
 * itself, so it proves the DTO accepts a parsed multipart body while saying
 * nothing about whether the real route parses one. This spec drives the real
 * `PointController` over HTTP for that reason.
 */
describe('POST /point/create-quest multipart wiring (integration)', () => {
  let app: INestApplication;
  const createQuest = jest.fn().mockReturnValue({ _id: 'quest-created' });

  const passThroughGuard = { canActivate: () => true };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PointController],
      providers: [
        { provide: PointService, useValue: {} },
        { provide: QuestAdminService, useValue: { createQuest } },
        { provide: QuestLeaderboardService, useValue: {} },
        { provide: TasksService, useValue: {} },
        { provide: QuestMediaQaService, useValue: {} },
        { provide: QuestTaskCatalogService, useValue: {} },
        { provide: QuestRevisionService, useValue: {} },
        { provide: ReferralProgrammeService, useValue: {} },
      ],
    })
      // Nest instantiates every guard the controller references, not only the
      // ones on the route under test, so all five are stubbed out.
      .overrideGuard(AuthAdminGuard)
      .useValue(passThroughGuard)
      .overrideGuard(RolesGuard)
      .useValue(passThroughGuard)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(passThroughGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(passThroughGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(passThroughGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    createQuest.mockClear();
  });

  it('given the admin campaign form > then the multipart fields reach the handler instead of failing validation', async () => {
    const response = await request(app.getHttpServer())
      .post('/point/create-quest')
      .field('request_key', 'quest-media:11111111-2222-3333-4444-555555555555')
      .field('campaign_revision', '0')
      .field('expected_config_revision', '0')
      .field('start_date', '2026-09-01T00:00:00.000Z')
      .field('end_date', '2026-09-30T16:59:59.999Z')
      .field('facebook_page', '')
      .field('facebook_post', '')
      .field('line', '');

    expect(response.status).toBe(201);
    expect(createQuest).toHaveBeenCalledTimes(1);

    const [dto] = createQuest.mock.calls[0] as [Record<string, unknown>];
    expect(dto).toMatchObject({
      request_key: 'quest-media:11111111-2222-3333-4444-555555555555',
      campaign_revision: 0,
      expected_config_revision: 0,
      facebook_page: '',
      facebook_post: '',
      line: '',
    });
    expect(dto.start_date).toBeInstanceOf(Date);
    expect(dto.end_date).toBeInstanceOf(Date);
  });

  it('given uploaded banners > then the files reach the handler under their slot names', async () => {
    const response = await request(app.getHttpServer())
      .post('/point/create-quest')
      .field('request_key', 'quest-media:66666666-7777-8888-9999-000000000000')
      .field('campaign_revision', '0')
      .field('expected_config_revision', '0')
      .field('start_date', '2026-09-01T00:00:00.000Z')
      .field('end_date', '2026-09-30T16:59:59.999Z')
      .field('facebook_page', '')
      .field('facebook_post', '')
      .field('line', '')
      .attach('banner_en', Buffer.from('fake-banner-en'), {
        filename: 'banner_en.png',
        contentType: 'image/png',
      })
      .attach('sub_banner_th', Buffer.from('fake-sub-banner-th'), {
        filename: 'sub_banner_th.png',
        contentType: 'image/png',
      });

    expect(response.status).toBe(201);

    const [, files] = createQuest.mock.calls[0] as [
      unknown,
      Record<string, { originalname: string }[]>,
    ];
    expect(Object.keys(files).sort()).toEqual(['banner_en', 'sub_banner_th']);
    expect(files.banner_en[0].originalname).toBe('banner_en.png');
  });
});
