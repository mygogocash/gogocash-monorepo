import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import cookieParser from 'cookie-parser';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as path from 'path';
import { SanitisedExceptionFilter } from './common/sanitised-exception.filter';
import { sanitiseLogUrl } from './common/sanitise-log-url';
import {
  API_CORS_ALLOWED_HEADERS,
  API_PREVIEW_CORS_ORIGINS,
  buildCorsAllowSet,
  isCorsOriginAllowed,
} from './common/cors-origins';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './common/validation-pipe.options';
import { shouldExposeApiDocs } from './common/api-docs-exposure';
import { describeSchedulerOwnership } from './common/scheduler-ownership';
import { assertProductionClosedWithdrawalContainment } from './withdraw/withdraw-gate';
import {
  DEPLOYMENT_REVISION_HEADER,
  getDeploymentProofIfAvailable,
} from './offer/deployment-proof';
import { resolveNestLoggerForPostHog } from './analytics/logging.nest-logger';
import { registerApiBodyParsers } from './common/register-api-body-parsers';

async function bootstrap() {
  assertProductionClosedWithdrawalContainment();
  // Single-owner audit line: which of the shared-DB singleton resources this
  // instance holds (see scheduler-ownership.ts). Must stay one greppable line.
  Logger.log(describeSchedulerOwnership(), 'Bootstrap');
  // rawBody preserves the unparsed buffer on request.rawBody for routes that
  // verify HMAC signatures (e.g. catalog webhooks).
  // PostHog Logs: when POSTHOG_LOGS_ENABLED, dual-write Nest Logger to OTLP.
  const posthogLogger = resolveNestLoggerForPostHog();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    ...(posthogLogger ? { logger: posthogLogger } : {}),
  });
  const deploymentProof = getDeploymentProofIfAvailable();
  if (deploymentProof) {
    app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader(DEPLOYMENT_REVISION_HEADER, deploymentProof.revision);
      next();
    });
  }
  // Security headers. CSP allows Swagger UI and the Telegram verify page inline
  // scripts; JSON API responses are unaffected.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
        },
      },
    }),
  );
  // Body size limits — defends against memory-exhaustion DoS via huge JSON.
  // File uploads use Multer (multipart) which is unaffected by these caps.
  registerApiBodyParsers(app);
  app.use(cookieParser());
  app.useGlobalFilters(new SanitisedExceptionFilter());
  // V-1 / #46: global request validation.
  //   - `transform: true`         — instantiate DTO classes + coerce types.
  //   - `whitelist: true`         — strip properties without class-validator
  //     decorators (defense-in-depth alongside mongoose strict).
  //   - `forbidNonWhitelisted: true` — 400 on unknown body fields instead of
  //     silently dropping them (requires every @Body() DTO field decorated).
  //   - `forbidUnknownValues: false` — REQUIRED. class-validator 0.15 otherwise
  //     400s any *decorator-less* class DTO / plain Object metatype. Keep until
  //     every body uses a fully decorated class DTO (inline `{ ... }` bodies
  //     still exist on a few admin/telegram routes).
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  // DEV ONLY: request logger so we can see incoming hits in the nest log.
  // Routed through sanitiseLogUrl so query-string values (tokens, secrets)
  // never land in logs even in this non-production path.
  if (process.env.NODE_ENV !== 'production') {
    app.use((req: any, _res: any, next: any) => {
      console.log(
        `[REQ] ${req.method} ${sanitiseLogUrl(req.originalUrl || req.url)}`,
      );
      next();
    });
  }
  // Browsers reject `origin: '*'` when `credentials: true`. Use an explicit
  // allow-list and fall through to reflect the origin for non-credentialed
  // requests (useful for public GETs, curl, Swagger UI, etc.).
  const CORS_ALLOWLIST = [
    // Dev (nested env)
    'https://app.dev.gogocash.co',
    'https://admin.dev.gogocash.co',
    'https://dev.gogocash.co',
    // Staging (nested env)
    'https://app.staging.gogocash.co',
    'https://admin.staging.gogocash.co',
    // Staging (legacy hyphenated hostnames — keep until fully migrated)
    'https://app-staging.gogocash.co',
    'https://admin-staging.gogocash.co',
    'https://staging.gogocash.co',
    'https://gogocash-staging-637d5.web.app',
    'https://gogocash-web--gogocash-app-staging.us-central1.hosted.app',
    // AI test
    'https://app-ai-test.gogocash.co',
    'https://admin-ai-test.gogocash.co',
    'https://gogocash-admin-ai-test.web.app',
    'https://gogocash-web-ai-test--gogocash-app-staging.us-central1.hosted.app',
    // Railway preview custom domains
    ...API_PREVIEW_CORS_ORIGINS,
    // Local dev
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002',
    // Expo web dev server (apps/mobile)
    'http://localhost:8081',
    'http://localhost:19006',
    // Production
    'https://app.gogocash.co',
    'https://admin.gogocash.co',
    // Path B readiness: Expo on apex (+ www before edge 301) — safe no-op for Path A
    'https://gogocash.co',
    'https://www.gogocash.co',
  ];
  // Extra origins supplied at deploy time via CORS_EXTRA_ORIGINS (comma-separated,
  // exact-match only — no wildcards): the Railway preview hosts during migration
  // testing and the production custom domains, without a per-environment code
  // change. Empty env reproduces the prior behavior exactly. See common/cors-origins.
  const corsAllowSet = buildCorsAllowSet(
    CORS_ALLOWLIST,
    process.env.CORS_EXTRA_ORIGINS,
  );
  app.enableCors({
    origin: (origin, callback) =>
      callback(null, isCorsOriginAllowed(corsAllowSet, origin)),
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: [...API_CORS_ALLOWED_HEADERS],
  });
  const config = new DocumentBuilder()
    .setTitle('GoGoCash API')
    .setDescription('GoGoCash customer, affiliate, and operations API')
    .setVersion('1.0')
    // กำหนด Security Scheme สำหรับ Admin Token
    // .addSecurity('admin-token', {
    //   type: 'apiKey',
    //   name: 'X-Admin-Token', // ชื่อ Header ที่จะส่ง Token
    //   in: 'header',
    // })
    .addBearerAuth(
      // This is the key part for Bearer token
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT', // Or whatever format your token is
        name: 'Authorization',
        in: 'header',
      },
      'access-token', // A unique name for this security scheme
    )
    // .addCookieAuth('access_token') // ✅ ให้ Swagger รู้ว่าใช้ cookie
    // .addCookieAuth('refresh_token') // ✅ เพิ่ม refresh token ด้วย
    .build();

  app.useStaticAssets(path.join(__dirname, '../uploads'));

  // The docs route mounts the whole API surface (every path + schema). Serving
  // it in production leaks that map behind a URL that is documented in-repo, so
  // it is not secret. Expose everywhere except production; production stays off
  // unless ops opts in with ENABLE_API_DOCS=1. See common/api-docs-exposure.
  if (
    shouldExposeApiDocs({
      nodeEnv: process.env.NODE_ENV,
      enableApiDocs: process.env.ENABLE_API_DOCS,
    })
  ) {
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('doc_68bf99fed9667685c1637607', app, document);
  }

  // prod-readiness F12: enable lifecycle shutdown hooks and drain gracefully on
  // SIGTERM/SIGINT. Without this, Nest never runs onModuleDestroy on an OS
  // signal, so AnalyticsService.onModuleDestroy() (PostHog flush) is dead code
  // and every Railway redeploy/scale-down drops buffered events and resets
  // in-flight connections. enableShutdownHooks() wires Nest's own SIGTERM/SIGINT
  // handling, which stops accepting new connections and awaits app.close()
  // (running destroy hooks) before exit.
  app.enableShutdownHooks();

  await app.listen(process.env.PORT ?? 8080);
}
bootstrap().catch((error) => {
  console.error('Fatal bootstrap error:', error);
  process.exit(1);
});
