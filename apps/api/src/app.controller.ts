import {
  Controller,
  Get,
  Header,
  Inject,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import type { Pool } from 'pg';

import { AppService } from './app.service';
import { adminForwarderSecretProblem } from './auth/admin-forwarder.guard';
import { resolveDataStoreConfig } from './config/data-store.config';
import { POSTGRES_POOL } from './data-access/data-access.module';

/** Cap on the readiness ping so a dead Mongo fails fast instead of hanging. */
const READINESS_PING_TIMEOUT_MS = 2_000;

export type ReadinessBody =
  | { status: 'ok' | 'degraded'; mongo: 'up' | 'down' }
  | { status: 'ok' | 'degraded'; postgres: 'up' | 'down' };

export const API_ROBOTS_TXT =
  'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /\nDisallow: /*\n';

@Controller()
export class AppController {
  private readonly logger = new Logger(AppController.name);
  private forwarderProblemLogged = false;

  constructor(
    private readonly appService: AppService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @Inject(POSTGRES_POOL)
    private readonly pgPool: Pool | null = null,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  // Origin robots.txt so Cloudflare's managed `Allow: /` does not leave the
  // API crawlable. Googlebot gets its own group because equal-length Allow +
  // Disallow on `*` resolves to Allow.
  @Get('robots.txt')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  getRobotsTxt(): string {
    return API_ROBOTS_TXT;
  }

  // Liveness probe for the platform (Railway healthcheck). It still never touches
  // Mongo: the connection is lazy (see app.module.ts), so the app binds the port
  // before the first DB handshake. A DB-touching probe would 503 during cold start
  // and fail the healthcheck. On Railway or in production a missing forwarder
  // secret makes it 503, the same fail-closed pattern as the admin's /api/health
  // (which checks the Cloudflare Access settings), so a deploy without the secret
  // fails its healthcheck and Railway keeps the previous deployment. The worker
  // has no HTTP listener, so it is unaffected.
  @Get('health')
  getHealth(): { status: 'ok' } {
    const problem = adminForwarderSecretProblem();
    if (problem) {
      if (!this.forwarderProblemLogged) {
        this.forwarderProblemLogged = true;
        this.logger.error(`/health is failing: ${problem}`);
      }
      throw new ServiceUnavailableException({ status: 'error' });
    }
    return { status: 'ok' };
  }

  // Readiness probe for monitoring and alerting (#2453). Unlike /health this
  // DOES touch Mongo, because a green liveness probe hid a six-hour preview
  // outage: mongod was gone, every data route hung on Mongoose's command
  // buffer, and /health still answered 200. Point uptime monitors here.
  //
  // Not wired to the platform healthcheck on purpose — that would reintroduce
  // the cold-start 503 the comment above guards against.
  @Get('health/ready')
  async getReadiness(): Promise<ReadinessBody> {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (await this.isPostgresReachable()) {
        return { status: 'ok', postgres: 'up' };
      }

      throw new ServiceUnavailableException({
        status: 'degraded',
        postgres: 'down',
      } satisfies ReadinessBody);
    }

    if (await this.isMongoReachable()) {
      return { status: 'ok', mongo: 'up' };
    }

    throw new ServiceUnavailableException({
      status: 'degraded',
      mongo: 'down',
    } satisfies ReadinessBody);
  }

  private async isPostgresReachable(): Promise<boolean> {
    if (!this.pgPool) return false;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.pgPool.query('SELECT 1'),
        new Promise((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('postgres ping timed out')),
            READINESS_PING_TIMEOUT_MS,
          );
          timer.unref?.();
        }),
      ]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async isMongoReachable(): Promise<boolean> {
    const admin = this.connection.db?.admin();
    if (!admin) return false;

    try {
      // Mongoose buffers commands while disconnected rather than throwing, so
      // an unbounded ping would hang exactly as the outage did. Race it.
      await Promise.race([
        admin.ping(),
        new Promise((_resolve, reject) => {
          setTimeout(
            () => reject(new Error('mongo ping timed out')),
            READINESS_PING_TIMEOUT_MS,
          ).unref?.();
        }),
      ]);
      return true;
    } catch {
      return false;
    }
  }
}
