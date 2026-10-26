import 'reflect-metadata';
import { gzipSync } from 'node:zlib';
import { Controller, Logger, Post } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { registerApiBodyParsers } from './register-api-body-parsers';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

@Controller()
class EchoController {
  @Post('echo')
  echo() {
    return { ok: true };
  }
}

/**
 * Real Nest wiring, not a bare Express app: the body parsers come from
 * registerApiBodyParsers and the filter is installed the way apps/api/src/main.ts
 * installs it (rawBody on the app, then the parsers, then the filter). A test
 * that skips the filter cannot see the 500 that clients got for a 413 or 415.
 */
describe('body-parser refusals through the real Nest wiring', () => {
  let app: NestExpressApplication;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeAll(async () => {
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const moduleRef = await Test.createTestingModule({
      controllers: [EchoController],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    registerApiBodyParsers(app);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    warnSpy.mockClear();
    errorSpy.mockClear();
  });

  it('given a gzip-encoded body > then answers 415 with the sanitised envelope and logs at warn', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send(gzipSync(JSON.stringify({ value: 1 })))
      .expect(415);

    expect(res.body).toEqual({
      statusCode: 415,
      message: 'Unsupported request body encoding',
      timestamp: expect.any(String),
      path: '/echo',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('given a body over the 256kb JSON limit > then answers 413 with the sanitised envelope and logs at warn', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ value: 'x'.repeat(300 * 1024) }))
      .expect(413);

    expect(res.body).toEqual({
      statusCode: 413,
      message: 'Request body is too large',
      timestamp: expect.any(String),
      path: '/echo',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('given malformed JSON > then still answers 400', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{"value":')
      .expect(400);

    expect(res.body.statusCode).toBe(400);
  });

  it('given valid JSON > then the route still answers 201', async () => {
    await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send({ value: 1 })
      .expect(201);
  });
});
