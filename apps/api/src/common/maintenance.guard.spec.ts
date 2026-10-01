import {
  CanActivate,
  Controller,
  Delete,
  Get,
  INestApplication,
  Injectable,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AdminWriteOperation } from '../admin/jwt-auth-admin.guard';
import {
  MaintenanceClickout,
  MaintenanceExempt,
  WritesOnGet,
} from './maintenance.decorators';
import { MaintenanceGuard } from './maintenance.guard';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

const reached = jest.fn();
const rateLimitSpy = jest.fn();

@Injectable()
class SpyRateLimitGuard implements CanActivate {
  canActivate(): boolean {
    rateLimitSpy();
    return true;
  }
}

@Controller('probe')
class ProbeController {
  @Get('read') read() {
    reached('GET read');
    return { ok: true };
  }
  @WritesOnGet()
  @Get('writes')
  writesOnGet() {
    reached('GET writes');
    return { ok: true };
  }
  @Post('write') post() {
    reached('POST');
    return { ok: true };
  }
  @Put('write') put() {
    reached('PUT');
    return { ok: true };
  }
  @Patch('write') patch() {
    reached('PATCH');
    return { ok: true };
  }
  @Delete('write') remove() {
    reached('DELETE');
    return { ok: true };
  }
  @MaintenanceExempt()
  @Post('exempt')
  exempt() {
    reached('POST exempt');
    return { ok: true };
  }
  @MaintenanceClickout()
  @Post('clickout')
  clickout() {
    reached('POST clickout');
    return { ok: true };
  }
  @UseGuards(SpyRateLimitGuard)
  @Post('limited')
  limited() {
    reached('POST limited');
    return { ok: true };
  }
}

@AdminWriteOperation()
@Controller('admin-probe')
class AdminProbeController {
  @Get('legacy') legacy() {
    reached('GET admin legacy');
    return { ok: true };
  }
}

describe('MaintenanceGuard (#3040)', () => {
  let app: INestApplication;
  const original = process.env.MAINTENANCE_MODE_ENABLED;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController, AdminProbeController],
      providers: [
        SpyRateLimitGuard,
        { provide: APP_GUARD, useClass: MaintenanceGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    if (original === undefined) delete process.env.MAINTENANCE_MODE_ENABLED;
    else process.env.MAINTENANCE_MODE_ENABLED = original;
  });
  beforeEach(() => {
    reached.mockClear();
    rateLimitSpy.mockClear();
    delete process.env.MAINTENANCE_RETRY_AFTER_SECONDS;
  });

  const http = () => request(app.getHttpServer());

  it('is inert with the switch off: every request reaches its handler', async () => {
    delete process.env.MAINTENANCE_MODE_ENABLED;
    await http().get('/probe/read').expect(200);
    await http().get('/probe/writes').expect(200);
    await http().post('/probe/write').expect(201);
    await http().delete('/probe/write').expect(200);
    await http().post('/probe/clickout').expect(201);
    await http().get('/admin-probe/legacy').expect(200);
    expect(reached).toHaveBeenCalledTimes(6);
  });

  describe('with MAINTENANCE_MODE_ENABLED=1', () => {
    beforeEach(() => {
      process.env.MAINTENANCE_MODE_ENABLED = '1';
    });

    it.each([
      ['post', '/probe/write'],
      ['put', '/probe/write'],
      ['patch', '/probe/write'],
      ['delete', '/probe/write'],
      ['get', '/probe/writes'],
      ['get', '/admin-probe/legacy'],
    ] as const)(
      'refuses %s %s with 503 MAINTENANCE and Retry-After',
      async (method, url) => {
        const res = await http()[method](url);
        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe('300');
        expect(res.body).toMatchObject({
          statusCode: 503,
          code: 'MAINTENANCE',
          retry_after_seconds: 300,
        });
        expect(reached).not.toHaveBeenCalled();
      },
    );

    it('answers Shop Now and click-out with 504, never 503', async () => {
      const res = await http().post('/probe/clickout');
      expect(res.status).toBe(504);
      expect(res.body).toMatchObject({ code: 'MAINTENANCE' });
      expect(reached).not.toHaveBeenCalled();
    });

    it('lets reads, HEAD and exempt routes through', async () => {
      await http().get('/probe/read').expect(200);
      await http().head('/probe/read').expect(200);
      await http().post('/probe/exempt').expect(201);
      // Express answers HEAD with the GET handler.
      expect(reached.mock.calls.map(([name]) => name)).toEqual([
        'GET read',
        'GET read',
        'POST exempt',
      ]);
    });

    it('refuses before any route guard runs, so a refused write never touches rate_limit_hits', async () => {
      await http().post('/probe/limited').expect(503);
      expect(rateLimitSpy).not.toHaveBeenCalled();
    });

    it('uses the configured retry hint', async () => {
      process.env.MAINTENANCE_RETRY_AFTER_SECONDS = '60';
      const res = await http().post('/probe/write');
      expect(res.headers['retry-after']).toBe('60');
      expect(res.body.retry_after_seconds).toBe(60);
    });
  });
});
