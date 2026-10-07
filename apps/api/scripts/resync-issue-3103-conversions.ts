/**
 * #3103 Lazada stuck-conversion recovery (dry-run by default).
 *
 * Two actions, both idempotent when applied through Nest services:
 *   1. Re-sync four Involve conversion ids (same effect as admin Re-sync /
 *      PATCH /admin/update-conversion/:id → JobService.syncConversionByConversionId).
 *   2. Claim-attach conversion 787184292 to the member who filed the claim
 *      (owner decision 2 Oct 2026) via attachClaimMemberToUnattributedConversion.
 *
 * NEVER run --apply against production from an agent. Production ops is #3116
 * (human Re-sync) plus founder-authorized claim-attach after this ships.
 *
 * Usage:
 *   # Plan only (default; no Mongo / Involve required):
 *   npm run resync:issue-3103
 *   npm run resync:issue-3103 -- --dry-run
 *
 *   # Staging apply (explicit):
 *   MONGO_URI='<staging>' npm run resync:issue-3103 -- --apply --confirm
 *
 *   # Optional: only resync, or only claim-attach:
 *   npm run resync:issue-3103 -- --apply --confirm --resync-only
 *   npm run resync:issue-3103 -- --apply --confirm --claim-attach-only
 */

import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { JobService } from '../src/withdraw/cronjob/job.service';
import { ConversionIngestService } from '../src/involve/conversion-ingest.service';
import {
  buildIssue3103Plan,
  ISSUE_3103_CLAIM_ATTACH,
  ISSUE_3103_RESYNC_CONVERSION_IDS,
} from '../src/involve/claim-attach-unattributed';

function parseCliArgs(): {
  isApply: boolean;
  isConfirmed: boolean;
  resyncOnly: boolean;
  claimAttachOnly: boolean;
  asJson: boolean;
} {
  const args = process.argv.slice(2);
  return {
    isApply: args.includes('--apply'),
    isConfirmed: args.includes('--confirm'),
    resyncOnly: args.includes('--resync-only'),
    claimAttachOnly: args.includes('--claim-attach-only'),
    asJson: args.includes('--json'),
  };
}

function printPlan(asJson: boolean): void {
  const plan = buildIssue3103Plan();
  if (asJson) {
    console.log(JSON.stringify({ mode: 'dry-run', plan }, null, 2));
    return;
  }
  console.log(
    '[resync-issue-3103] DRY-RUN (default). No Involve / Mongo writes.\n',
  );
  console.log('Planned actions:');
  for (const step of plan) {
    if (step.kind === 'resync') {
      console.log(
        `  - resync conversion_id=${step.conversionId}  (${step.effect})`,
      );
    } else {
      console.log(
        `  - claim_attach conversion_id=${step.conversionId} user_id=${step.userId} order=${step.orderId}`,
      );
      console.log(`      note: ${step.note}`);
    }
  }
  console.log(
    '\nTo apply on a NON-production target:\n' +
      '  MONGO_URI=<staging> npm run resync:issue-3103 -- --apply --confirm\n' +
      'Production ops for the four resyncs is tracked in #3116 (human admin Re-sync).\n' +
      'See docs/issue-3103-lazada-stuck-conversion-runbook.md.',
  );
}

async function runApply(options: {
  resyncOnly: boolean;
  claimAttachOnly: boolean;
}): Promise<void> {
  console.log(
    '[resync-issue-3103] APPLY starting (Nest context). Target is whatever MONGO_URI points at.',
  );

  // AppModule's MongooseModule.forRoot reads MONGO_APP_NAME when app.module is
  // first loaded, so name this script's connection before requiring it (#3015).
  // Basename of this file → gogocash-script-resync-issue-3103-conversions.
  process.env.MONGO_APP_NAME =
    'gogocash-script-resync-issue-3103-conversions';
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded after MONGO_APP_NAME
  const { AppModule } =
    require('../src/app.module') as typeof import('../src/app.module');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  const results: Array<Record<string, unknown>> = [];
  try {
    const jobService = app.get(JobService);
    const ingest = app.get(ConversionIngestService);

    if (!options.claimAttachOnly) {
      for (const conversionId of ISSUE_3103_RESYNC_CONVERSION_IDS) {
        console.log(`[resync-issue-3103] resync ${conversionId}…`);
        try {
          const sync = await jobService.syncConversionByConversionId(
            conversionId,
          );
          results.push({ kind: 'resync', conversionId, ok: true, sync });
        } catch (error) {
          results.push({
            kind: 'resync',
            conversionId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    if (!options.resyncOnly) {
      const claim = ISSUE_3103_CLAIM_ATTACH;
      console.log(
        `[resync-issue-3103] claim-attach ${claim.conversionId} → ${claim.userId}…`,
      );
      const attached = await ingest.attachClaimMemberToUnattributedConversion(
        claim.conversionId,
        {
          userId: claim.userId,
          reviewedBy: 'script:resync-issue-3103',
          note: claim.note,
          orderId: claim.orderId,
        },
      );
      results.push({ kind: 'claim_attach', ...attached });
    }
  } finally {
    await app.close();
  }

  console.log('[resync-issue-3103] APPLY complete:');
  console.log(JSON.stringify(results, null, 2));
}

async function main(): Promise<void> {
  const { isApply, isConfirmed, resyncOnly, claimAttachOnly, asJson } =
    parseCliArgs();

  if (resyncOnly && claimAttachOnly) {
    console.error(
      '[resync-issue-3103] REFUSED: use at most one of --resync-only / --claim-attach-only.',
    );
    process.exit(1);
  }

  if (!isApply) {
    printPlan(asJson);
    return;
  }

  if (!isConfirmed) {
    console.error(
      '[resync-issue-3103] REFUSED: --apply requires explicit --confirm.',
    );
    process.exit(1);
  }

  const mongoUri = process.env.MONGO_URI || process.env.DATABASE_URL;
  if (!mongoUri) {
    console.error(
      '[resync-issue-3103] ERROR: MONGO_URI or DATABASE_URL is required for --apply.',
    );
    process.exit(1);
  }

  // Soft guard — agents must not apply to production. Operators who truly mean
  // production must set ALLOW_ISSUE_3103_PROD_APPLY=1 after founder approval.
  const looksProd =
    /gogocash|prod|railway|atlas/i.test(mongoUri) &&
    !/staging|localhost|127\.0\.0\.1/i.test(mongoUri);
  if (looksProd && process.env.ALLOW_ISSUE_3103_PROD_APPLY !== '1') {
    console.error(
      '[resync-issue-3103] REFUSED: MONGO_URI looks like production. ' +
        'Use admin Re-sync (#3116) or set ALLOW_ISSUE_3103_PROD_APPLY=1 after founder approval.',
    );
    process.exit(1);
  }

  await runApply({ resyncOnly, claimAttachOnly });
}

void main().catch((error) => {
  console.error('[resync-issue-3103] FATAL:', error);
  process.exit(1);
});
