import 'reflect-metadata';
import {
  Body,
  Controller,
  INestApplication,
  Put,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { OverrideCreditScoreDto } from './credit-score.dto';

@Controller('credit-score-override-test')
class OverrideTestController {
  @Put()
  override(@Body() dto: OverrideCreditScoreDto) {
    return dto;
  }
}

/**
 * #4070: the admin sent `adminId: "admin"` with every override and this pipe
 * refused it, so no override saved from the admin. The API takes the acting
 * admin from the session; these two fields are the whole body contract.
 */
describe('OverrideCreditScoreDto under the global ValidationPipe (#4070)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OverrideTestController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts the score and the reason', async () => {
    const response = await request(app.getHttpServer())
      .put('/credit-score-override-test')
      .send({ newScore: 650, reason: 'goodwill' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ newScore: 650, reason: 'goodwill' });
  });

  it('refuses an adminId in the body with 400: the admin comes from the session', async () => {
    const response = await request(app.getHttpServer())
      .put('/credit-score-override-test')
      .send({ newScore: 650, reason: 'goodwill', adminId: 'admin' });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain(
      'property adminId should not exist',
    );
  });

  it.each([
    ['an empty', ''],
    ['a whitespace-only', '   '],
  ])('refuses %s reason with 400 (#4070)', async (_label, reason) => {
    const response = await request(app.getHttpServer())
      .put('/credit-score-override-test')
      .send({ newScore: 650, reason });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain(
      'reason should not be empty',
    );
  });

  it('trims the reason it accepts (#4070)', async () => {
    const response = await request(app.getHttpServer())
      .put('/credit-score-override-test')
      .send({ newScore: 650, reason: '  goodwill  ' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ newScore: 650, reason: 'goodwill' });
  });
});
