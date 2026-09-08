import {
  Controller,
  Get,
  Header,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

import { AppService } from './app.service';

/** Cap on the readiness ping so a dead Mongo fails fast instead of hanging. */
const READINESS_PING_TIMEOUT_MS = 2_000;

export type ReadinessBody = {
  status: 'ok' | 'degraded';
  mongo: 'up' | 'down';
};

export const API_ROBOTS_TXT =
  'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /\nDisallow: /*\n';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    @InjectConnection() private readonly connection: Connection,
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

  // Liveness probe for the platform (Railway healthcheck). Deliberately does
  // NOT touch Mongo: the connection is lazy (see app.module.ts), so the app
  // binds the port before the first DB handshake. A DB-touching probe would
  // 503 during cold start and fail the healthcheck.
  @Get('health')
  getHealth(): { status: 'ok' } {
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
    if (await this.isMongoReachable()) {
      return { status: 'ok', mongo: 'up' };
    }

    throw new ServiceUnavailableException({
      status: 'degraded',
      mongo: 'down',
    } satisfies ReadinessBody);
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
