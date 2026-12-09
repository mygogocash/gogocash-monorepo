import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from '../data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../data-access/transaction.mongo.adapter';
import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { EmailModule } from '../email/email.module';
import { EmailService } from '../email/email.service';
import { BrandedEmailRenderer } from '../email/branded-email.renderer';

import { AdminProblemReportsController } from './admin-problem-reports.controller';
import {
  MongoProblemReportAdapter,
  PROBLEM_REPORT_PORT_PROVIDER,
} from './problem-report.mongo.adapter';
import { ProblemReportModule } from './problem-report.module';
import { ProblemReportPort } from './problem-report.port';
import { PostgresProblemReportAdapter } from './problem-report.postgres.adapter';
import { ProblemReportService } from './problem-report.service';
import { ProblemReportRecord } from './schemas/problem-report-record.schema';
import { ProblemReportSettings } from './schemas/problem-report-settings.schema';

/*
 * #5710 E7: the wiring Send to Super Admin needs. The controller takes the
 * scope service as a required dependency, the service takes the API's own
 * mailer, and nothing here may add a provider or a secret of its own for
 * email: unit tests of the controller and the service build both by hand, so
 * only these pins notice a module that stopped importing one of them.
 */

const metadata = (key: string) =>
  (Reflect.getMetadata(key, ProblemReportModule) ?? []) as unknown[];

type Provided = { provide?: unknown };

describe('ProblemReportModule (#5710 E7)', () => {
  it('imports the admin scope, the activity log and the email module', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([
        AdminScopeModule,
        AdminActivityModule,
        EmailModule,
      ]),
    );
  });

  it('sends through the existing email service: it provides no mailer or renderer of its own', () => {
    const provided = metadata(MODULE_METADATA.PROVIDERS);
    expect(provided).not.toContain(EmailService);
    expect(provided).not.toContain(BrandedEmailRenderer);
    // The only providers are the service, its port and the three guards.
    expect(provided).toEqual([
      ProblemReportService,
      PROBLEM_REPORT_PORT_PROVIDER,
      AuthAdminGuard,
      RolesGuard,
      RateLimitGuard,
    ]);
  });

  it('registers its controller and the two collections it writes', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS)).toEqual([
      AdminProblemReportsController,
    ]);
    const features = metadata(MODULE_METADATA.IMPORTS).find((entry) => {
      const providers = (entry as { providers?: unknown }).providers;
      return (
        Array.isArray(providers) &&
        providers.some(
          (provider: Provided) =>
            provider?.provide === getModelToken(ProblemReportSettings.name),
        )
      );
    }) as { providers: Provided[] } | undefined;
    expect(features).toBeDefined();
    expect(features!.providers.map((provider) => provider.provide)).toEqual(
      expect.arrayContaining([
        getModelToken(ProblemReportSettings.name),
        getModelToken(ProblemReportRecord.name),
      ]),
    );
  });

  it('exports nothing: no other module sends or reads a problem report', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual([]);
  });

  it('is registered in the application module', () => {
    const appModule = readFileSync(join(__dirname, '../app.module.ts'), 'utf8');
    expect(appModule).toContain(
      "import { ProblemReportModule } from './problem-report/problem-report.module';",
    );
    expect(appModule).toMatch(/imports: \[[\s\S]*\n\s+ProblemReportModule,/);
  });

  describe('PROBLEM_REPORT_PORT_PROVIDER DI routing', () => {
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPgUrl;
    });

    it('resolves ProblemReportPort to MongoProblemReportAdapter by default', async () => {
      delete process.env.DATA_STORE;
      const moduleRef = await Test.createTestingModule({
        providers: [
          PROBLEM_REPORT_PORT_PROVIDER,
          { provide: getModelToken(ProblemReportSettings.name), useValue: {} },
          { provide: getModelToken(ProblemReportRecord.name), useValue: {} },
        ],
      }).compile();
      try {
        expect(moduleRef.get(ProblemReportPort)).toBeInstanceOf(
          MongoProblemReportAdapter,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('resolves ProblemReportPort to PostgresProblemReportAdapter when DATA_STORE=postgres', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      const moduleRef = await Test.createTestingModule({
        providers: [
          PROBLEM_REPORT_PORT_PROVIDER,
          {
            provide: POSTGRES_POOL,
            useValue: {
              query: jest.fn(),
              connect: jest.fn(),
            } as unknown as Pool,
          },
        ],
      }).compile();
      try {
        expect(moduleRef.get(ProblemReportPort)).toBeInstanceOf(
          PostgresProblemReportAdapter,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      await expect(
        Test.createTestingModule({
          providers: [
            PROBLEM_REPORT_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
