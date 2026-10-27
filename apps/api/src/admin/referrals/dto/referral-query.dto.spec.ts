import 'reflect-metadata';
import {
  Controller,
  Get,
  INestApplication,
  Query,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { ReferralsController } from '../referrals.controller';
import { ReferralQueryDto, ReferralUserQueryDto } from './referral.dto';

@Controller('referral-query-test')
class ReferralQueryTestController {
  @Get('member')
  member(@Query() query: ReferralUserQueryDto) {
    return query;
  }

  @Get('list')
  list(@Query() query: ReferralQueryDto) {
    return query;
  }
}

/**
 * #4067: one member's Referrals tab takes a Conversions band and join days;
 * the main list does not, because a band is worked out per friend. These run
 * the repo's own global pipe, so they pin what each route accepts.
 */
describe('the Referrals queries under the global ValidationPipe (#4067)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ReferralQueryTestController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('the member route takes a band and join days', async () => {
    const response = await request(app.getHttpServer())
      .get('/referral-query-test/member')
      .query({
        conversions: 'at_limit',
        joined_from: '2026-10-01',
        joined_to: '2026-10-31',
      });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      conversions: 'at_limit',
      joined_from: '2026-10-01',
      joined_to: '2026-10-31',
    });
  });

  it('refuses a band it does not know', async () => {
    const response = await request(app.getHttpServer())
      .get('/referral-query-test/member')
      .query({ conversions: 'lots' });
    expect(response.status).toBe(400);
  });

  it('refuses a join day not written YYYY-MM-DD', async () => {
    const response = await request(app.getHttpServer())
      .get('/referral-query-test/member')
      .query({ joined_from: '01/10/2026' });
    expect(response.status).toBe(400);
  });

  it('the main list is unchanged: it still refuses a band', async () => {
    const response = await request(app.getHttpServer())
      .get('/referral-query-test/list')
      .query({ conversions: 'none' });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain(
      'property conversions should not exist',
    );
  });

  it('the real member route reads the member query', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      ReferralsController.prototype,
      'getUserSummary',
    ) as unknown[];
    expect(types[1]).toBe(ReferralUserQueryDto);
  });
});
