import {
  MAINTENANCE_CLICKOUT_HTTP_STATUS,
  MAINTENANCE_ERROR_CODE,
  MAINTENANCE_HTTP_STATUS,
} from '@gogocash/contracts';
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import { ADMIN_WRITE_OPERATION_KEY } from '../admin/jwt-auth-admin.guard';
import {
  MAINTENANCE_CLICKOUT_KEY,
  MAINTENANCE_EXEMPT_KEY,
  WRITES_ON_GET_KEY,
} from './maintenance.decorators';
import { readMaintenanceMode } from './maintenance-mode';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The migration freeze's maintenance window (#3040, plan §9.2). Registered as
 * the global APP_GUARD, so it runs before every route guard: a refused write
 * never reaches RateLimitGuard and never writes rate_limit_hits.
 *
 * Inert unless MAINTENANCE_MODE_ENABLED=1. When on, every write answers 503
 * MAINTENANCE with Retry-After: any non-GET/HEAD/OPTIONS request, a GET marked
 * @WritesOnGet(), and an admin @AdminWriteOperation() route. There is no
 * read-only-POST allowance: a POST is a write unless it is
 * @MaintenanceExempt(). Shop Now and click-out (@MaintenanceClickout()) answer
 * 504, because installed apps read a mint 503 as a frozen shop (#3041).
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const mode = readMaintenanceMode();
    if (!mode.enabled || context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    const marked = (key: string) =>
      this.reflector.getAllAndOverride<boolean>(key, targets) === true;
    if (marked(MAINTENANCE_EXEMPT_KEY)) return true;

    const http = context.switchToHttp();
    const method = http.getRequest<Request>().method.toUpperCase();
    const write =
      !SAFE_METHODS.has(method) ||
      marked(WRITES_ON_GET_KEY) ||
      marked(ADMIN_WRITE_OPERATION_KEY);
    if (!write) return true;

    http
      .getResponse<Response>()
      .setHeader('Retry-After', String(mode.retryAfterSeconds));
    throw new HttpException(
      {
        code: MAINTENANCE_ERROR_CODE,
        message:
          'GoGoCash is having a short maintenance break. Please try again in a few minutes.',
        retry_after_seconds: mode.retryAfterSeconds,
      },
      marked(MAINTENANCE_CLICKOUT_KEY)
        ? MAINTENANCE_CLICKOUT_HTTP_STATUS
        : MAINTENANCE_HTTP_STATUS,
    );
  }
}
