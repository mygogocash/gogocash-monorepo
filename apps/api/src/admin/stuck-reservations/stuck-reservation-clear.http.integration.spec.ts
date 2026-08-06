import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { MAX_CLEAR_BATCH } from './dto/clear-stuck-reservations.dto';
import { StuckReservationAdminController } from './stuck-reservation-admin.controller';
import { StuckReservationAdminService } from './stuck-reservation-admin.service';

/**
 * PARKED RESIDUAL (final whole-branch review): everything else that proves
 * `ClearStuckReservationsDto` rejects bad input (the DTO spec, the e2e spec)
 * either calls `class-validator` directly or calls the service directly.
 * Neither exercises the ACTUAL route with the REAL global `ValidationPipe`
 * (`whitelist` + `forbidNonWhitelisted`, main.ts) in front of it. A pipe that
 * was never wired to this controller, or a DTO whose decorators were stripped
 * by the build, would pass both of those and still let
 * `{"reservation_ids":[{"$gt":""}]}` reach `findOne({ _id: id })` on a
 * money-path write. This is the test that closes that gap.
 */
describe('POST /admin/affiliate/stuck-reservations/clear HTTP boundary', () => {
  let app: INestApplication;
  const clear = jest.fn();

  beforeAll(async () => {
    const allow = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [StuckReservationAdminController],
      providers: [
        Reflector,
        { provide: StuckReservationAdminService, useValue: { clear } },
      ],
    })
      // Auth/role enforcement is covered elsewhere; overridden here so the
      // request reaches the global ValidationPipe under test rather than
      // 401ing on a guard that needs a real JwtService + Mongo connection.
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    clear.mockReset();
    clear.mockResolvedValue({ cleared: 0, refused: [] });
  });

  it('rejects a Mongo operator injection element before it reaches the service', async () => {
    const response = await request(app.getHttpServer())
      .post('/admin/affiliate/stuck-reservations/clear')
      .send({ reservation_ids: [{ $gt: '' }] })
      .expect(400);

    expect(response.body.message ?? JSON.stringify(response.body)).toBeTruthy();
    expect(clear).not.toHaveBeenCalled();
  });

  it('rejects reservation_ids that is not an array', async () => {
    await request(app.getHttpServer())
      .post('/admin/affiliate/stuck-reservations/clear')
      .send({ reservation_ids: 'not-an-array' })
      .expect(400);

    expect(clear).not.toHaveBeenCalled();
  });

  it('rejects a batch larger than the sweep can ever alert on in one pass', async () => {
    await request(app.getHttpServer())
      .post('/admin/affiliate/stuck-reservations/clear')
      .send({
        reservation_ids: Array.from(
          { length: MAX_CLEAR_BATCH + 1 },
          (_, index) => `res-${index}`,
        ),
      })
      .expect(400);

    expect(clear).not.toHaveBeenCalled();
  });

  it('rejects an unknown top-level field, proving forbidNonWhitelisted engages', async () => {
    await request(app.getHttpServer())
      .post('/admin/affiliate/stuck-reservations/clear')
      .send({ reservation_ids: ['ok'], extra: 'field' })
      .expect(400);

    expect(clear).not.toHaveBeenCalled();
  });

  it('accepts a well-formed body and reaches the service', async () => {
    clear.mockResolvedValue({ cleared: 1, refused: [] });

    const response = await request(app.getHttpServer())
      .post('/admin/affiliate/stuck-reservations/clear')
      .send({ reservation_ids: ['res-1'] })
      .expect(201);

    expect(response.body).toEqual({ cleared: 1, refused: [] });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear.mock.calls[0][0]).toEqual(['res-1']);
  });
});
