import { ValidationPipe } from '@nestjs/common';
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
import { assignRequestId, requestIdOf } from './common/request-id';
import {
  API_CORS_ALLOWED_HEADERS,
  apiBaseCorsOrigins,
  buildCorsAllowSet,
  isCorsOriginAllowed,
} from './common/cors-origins';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './common/validation-pipe.options';
import { apiHelmetCspDirectives } from './common/api-csp';
import { shouldExposeApiDocs } from './common/api-docs-exposure';
import {
  runBootstrapPreflight,
  runHttpBootstrapPreflight,
} from './common/bootstrap-preflight';
import {
  DEPLOYMENT_REVISION_HEADER,
  getDeploymentProofIfAvailable,
} from './offer/deployment-proof';
import { registerMaintenanceWritesGate } from './common/maintenance-gate';
import { registerApiBodyParsers } from './common/register-api-body-parsers';
import { DrainingExpressAdapter } from './common/shutdown/draining-express-adapter';
import { GracefulDrainService } from './common/shutdown/graceful-drain.service';

async function bootstrap() {
  // Safety prologue shared with src/worker.ts (withdrawal containment assert,
  // scheduler-ownership audit line, PostHog dual-write logger resolution).
  const bootstrapOptions = runBootstrapPreflight();
  // HTTP-only audit lines (Play Integrity mode, default off) — see
  // runHttpBootstrapPreflight for why the worker does not log them.
  runHttpBootstrapPreflight();
  // rawBody preserves the unparsed buffer on request.rawBody for routes that
  // verify HMAC signatures (e.g. catalog webhooks).
  // #4193: the adapter waits for running handlers in beforeClose(), which Nest
  // awaits before the destroy hooks. Its waitForHandlers is wired before shutdown.
  const adapter = new DrainingExpressAdapter();
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    adapter,
    {
      rawBody: true,
      // #4193: a request that arrives after shutdown starts gets a clean 503
      // (Connection: close) instead of reaching an app that is closing.
      return503OnClosing: true,
      ...bootstrapOptions,
    },
  );
  // #5710 E2: before any other middleware, so every answer carries
  // x-request-id (a body-parser refusal and an unknown route included) and
  // the log lines for the request carry the same id. See common/request-id.
  app.use(assignRequestId);
  const deploymentProof = getDeploymentProofIfAvailable();
  if (deploymentProof) {
    app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader(DEPLOYMENT_REVISION_HEADER, deploymentProof.revision);
      next();
    });
  }
  // #2070 — JSON routes get script-src 'self' only. Swagger and the local
  // Telegram verify HTML still need 'unsafe-inline'; that is scoped to those
  // paths in apiHelmetCspDirectives, not granted to /health or money JSON.
  app.use((req: Request, res: Response, next: NextFunction) => {
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: apiHelmetCspDirectives(req.path),
      },
    })(req, res, next);
  });
  // The CORS allow-set is built here so the freeze gate below can use it.
  const CORS_ALLOWLIST = apiBaseCorsOrigins(process.env);
  // Extra origins supplied at deploy time via CORS_EXTRA_ORIGINS (comma-separated,
  // exact-match only — no wildcards): the Railway preview hosts during migration
  // testing and the production custom domains, without a per-environment code
  // change. Empty env reproduces the prior behavior exactly. See common/cors-origins.
  const corsAllowSet = buildCorsAllowSet(
    CORS_ALLOWLIST,
    process.env.CORS_EXTRA_ORIGINS,
  );
  // #6406: the write freeze. Off unless MAINTENANCE_WRITES_FROZEN_ENABLED is
  // exactly `1`; then every write is answered 503 here, before the body
  // parsers, the guards and the handlers, so a frozen write is never read,
  // never rate limited and never reaches the database. It sets the CORS
  // headers itself because enableCors runs later. See common/maintenance-gate.
  registerMaintenanceWritesGate(app, corsAllowSet);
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
        `[REQ] ${req.method} ${sanitiseLogUrl(req.originalUrl || req.url)} request_id=${requestIdOf(req)}`,
      );
      next();
    });
  }
  // Browsers reject `origin: '*'` when `credentials: true`. Use an explicit
  // allow-list (corsAllowSet, built above) and fall through to reflect the
  // origin for non-credentialed requests (useful for public GETs, curl,
  // Swagger UI, etc.).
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
  // handling and awaits app.close() (running destroy hooks) before exit. The
  // draining HTTP adapter waits for running handlers in beforeClose(), before any
  // destroy hook, while the server keeps listening and answers 503 until
  // dispose(), so it does not stop accepting connections at the signal (#4193).
  // The drain does not guarantee that no request is left running against a
  // closed client: guards, @Res() handlers and the 20 s cap are known gaps.
  adapter.waitForHandlers = () => app.get(GracefulDrainService).drain();
  app.enableShutdownHooks();

  await app.listen(process.env.PORT ?? 8080);
}
bootstrap().catch((error) => {
  console.error('Fatal bootstrap error:', error);
  process.exit(1);
});
