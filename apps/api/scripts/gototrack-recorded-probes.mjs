#!/usr/bin/env node
/**
 * Probe mutants P01-P35 (#6890 review): each should fail
 * gototrack.recorded.mongo.spec.ts on at least one named step.
 *
 * Mutations run only in a detached git worktree. The checkout this process
 * was started from is never written. SIGINT and SIGTERM remove the worktree.
 * A SIGKILL can leave that worktree directory; it cannot leave a mutated
 * production file. Set GOTOTRACK_PROBE_ONLY=P01,P16 to run a subset.
 */
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '../../..');
const api = path.join(root, 'apps/api');
const spec = 'src/gototrack/gototrack.recorded.mongo.spec.ts';

const WATCHED = [
  'apps/api/src/gototrack/gototrack.service.ts',
  'apps/api/src/gototrack/gototrack-agent.service.ts',
];

if (process.env.GOTOTRACK_PROBE_INSIDE !== '1') {
  process.exit(await runOutside());
}

/** @type {Array<{id:string,file:string,mutate:(s:string)=>string|null,expect:string[]}>} */
const PROBES = [
  {
    id: 'P01',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '  private async activateUnrecorded(\n    userId: string,\n    request: ActivationRequestDto,\n    tap: TrackingTapContext,\n  ): Promise<ActivationResponse> {\n    assertGototrackEnabled();',
        '  private async activateUnrecorded(\n    userId: string,\n    request: ActivationRequestDto,\n    tap: TrackingTapContext,\n  ): Promise<ActivationResponse> {\n    /* probe removed gate */',
      ),
    expect: ['41-activate-gate-off'],
  },
  {
    id: 'P02',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '  async updateSettings(userId: string, settings: GototrackSettingsDto) {\n    assertGototrackEnabled();',
        '  async updateSettings(userId: string, settings: GototrackSettingsDto) {\n    /* probe */',
      ),
    expect: ['50-settings-update-gate-off'],
  },
  {
    id: 'P03',
    file: 'src/gototrack/gototrack-agent.service.ts',
    mutate: (s) =>
      s.replace(
        '  async searchMerchants(query?: string) {\n    assertGototrackEnabled();',
        '  async searchMerchants(query?: string) {\n    /* probe */',
      ),
    expect: ['51-agent-search-gate-off'],
  },
  {
    id: 'P04',
    file: 'src/gototrack/gototrack-agent.service.ts',
    mutate: (s) =>
      s.replace(
        '  async getTimeline(userId: string) {\n    assertGototrackEnabled();',
        '  async getTimeline(userId: string) {\n    /* probe */',
      ),
    expect: ['52-agent-timeline-gate-off'],
  },
  {
    id: 'P05',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "    if (settings?.enabled !== true) {\n      throw new BadRequestException('GoGoTrack tracking is disabled');\n    }\n    const mintIdentity = await this.resolveMintIdentity(request.merchantId);",
        '    const mintIdentity = await this.resolveMintIdentity(request.merchantId);',
      ),
    expect: ['42-activate-consent-off'],
  },
  {
    id: 'P06',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '    if (\n      settings?.enabled !== true ||\n      settings.screenshot_recovery_enabled === false\n    ) {',
        '    if (\n      settings.screenshot_recovery_enabled === false\n    ) {',
      ),
    expect: ['53-screenshot-consent-off'],
  },
  {
    id: 'P07',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "    if (!merchant) {\n      throw new BadRequestException('Unknown or disabled GoGoTrack merchant');\n    }",
        "    if (false) {\n      throw new BadRequestException('Unknown or disabled GoGoTrack merchant');\n    }",
      ),
    expect: ['43-activate-unknown-merchant'],
  },
  {
    id: 'P08',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "    if (!merchant.offer_id || !merchant.network_merchant_id) {\n      throw new BadRequestException(\n        'GoGoTrack merchant is not activatable yet',\n      );\n    }",
        "    if (false) {\n      throw new BadRequestException(\n        'GoGoTrack merchant is not activatable yet',\n      );\n    }",
      ),
    expect: ['44-activate-merchant-not-activatable'],
  },
  {
    id: 'P09',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "    if (!detectionEvent) {\n      throw new BadRequestException(\n        'Invalid GoGoTrack detection event for activation',\n      );\n    }",
        "    if (false) {\n      throw new BadRequestException(\n        'Invalid GoGoTrack detection event for activation',\n      );\n    }",
      ),
    expect: ['45-activate-bad-detection-id'],
  },
  {
    id: 'P10',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '      if (isMongoDuplicateKeyError(error)) {\n        // F8 — a duplicate-key on the reserved insert means a concurrent',
        '      if (false && isMongoDuplicateKeyError(error)) {\n        // F8 — a duplicate-key on the reserved insert means a concurrent',
      ),
    expect: ['70-activate-duplicate-key-e11000-409'],
  },
  {
    id: 'P11',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '      await this.activationEventModel.deleteOne({ _id: activation._id });',
        '      /* probe: skip rollback */',
      ),
    expect: ['49-activate-involve-502'],
  },
  {
    id: 'P12',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '      if (existingActivation) {\n        // F8 — activation is idempotent',
        '      if (false && existingActivation) {\n        // F8 — activation is idempotent',
      ),
    expect: ['47-activate-idempotent-retry'],
  },
  {
    id: 'P13',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '      if ([400, 404, 422].includes(upstreamStatusCode ?? 0)) {',
        '      if (false) {',
      ),
    expect: ['48-activate-involve-422'],
  },
  {
    id: 'P14',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "  return /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : 'TH';",
        "  return 'SG';",
      ),
    expect: ['61-merchants-catalog-default-country'],
  },
  // P15 (normalizeCatalogCountry uppercase) is semantically equivalent at the
  // service/HTTP boundary: normalizeCatalogCountry is module-private and its
  // sole caller immediately passes the 2-char value to customerLiveOfferFilter ->
  // toIso2Server, which also uppercases 2-char strings.
  {
    id: 'P15',
    file: 'src/gototrack/gototrack.service.ts',
    equivalent: true,
    mutate: (s) =>
      s.replace(
        "  return /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : 'TH';",
        "  return /^[A-Za-z]{2}$/.test(value) ? value : 'TH';",
      ),
    expect: [],
  },
  {
    id: 'P16',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) => s.replace('.sort({ observed_at: -1 })', '.sort({})'),
    expect: ['65-timeline-two-detections-sort'],
  },
  {
    id: 'P17',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace('.sort({ createdAt: -1 })', '.sort({ createdAt: 1 })'),
    expect: ['66-timeline-two-activations-sort'],
  },
  {
    id: 'P18',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace('.sort({ observed_at: -1 })', '.sort({ observed_at: 1 })'),
    expect: ['65-timeline-two-detections-sort'],
  },
  {
    id: 'P19',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "    if (match.matched) {\n      await this.analytics.capture(\n        'gototrack_merchant_detected',",
        "    if (false && match.matched) {\n      await this.analytics.capture(\n        'gototrack_merchant_detected',",
      ),
    expect: ['04-detect-package-match'],
  },
  {
    id: 'P20',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replaceAll(
        "'gototrack_activation_completed'",
        "'gototrack_activation_wrong_event'",
      ),
    expect: ['16-activate-happy', '17-agent-activate-cashback'],
  },
  {
    id: 'P21',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) => s.replace('textMatch ? 0.8 : 0', 'textMatch ? 0.5 : 0'),
    expect: ['57-detect-notification-match'],
  },
  {
    id: 'P22',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        'domainMatches(domain, candidate)',
        'false && domainMatches(domain, candidate)',
      ),
    expect: ['56-detect-browser-url-match'],
  },
  {
    id: 'P24',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "            ? ('manual_review' as const)\n            : ('activate' as const);",
        "            ? ('activate' as const)\n            : ('activate' as const);",
      ),
    expect: ['68-detect-manual-review-merchant'],
  },
  {
    id: 'P25',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '    const observation = match.matched\n      ? {\n          package_name: request.packageName,\n          url: detectionRequest.url,\n          notification_text: detectionRequest.notificationText,\n        }\n      : {};',
        '    const observation = {\n          package_name: request.packageName,\n          url: detectionRequest.url,\n          notification_text: detectionRequest.notificationText,\n        };',
      ),
    expect: ['59-detect-unmatched-privacy'],
  },
  {
    id: 'P26',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        ".replace(/\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b/gi, '[redacted-email]')",
        '/* probe redaction disabled */',
      ),
    expect: ['60-detect-notification-email-redaction'],
  },
  {
    id: 'P27',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        "      .filter((merchant) => {\n        const name = (merchant.merchant_name ?? '').trim().toLowerCase();\n        if (listedNames.has(name)) return false;\n        listedNames.add(name);\n        return true;\n      });",
        '.filter(() => true);',
      ),
    expect: ['64-merchants-catalog-second-offer'],
  },
  {
    id: 'P28',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '      .filter(\n        (offer) => !mapped.has(catalogOfferKey(offer.source, offer.offer_id)),\n      )',
        '      ',
      ),
    expect: ['64-merchants-catalog-second-offer'],
  },
  {
    id: 'P29',
    file: 'src/gototrack/gototrack-agent.service.ts',
    mutate: (s) =>
      s.replace("source: 'gototrack_agent'", "source: 'gototrack'"),
    expect: ['17-agent-activate-cashback'],
  },
  {
    id: 'P30',
    file: 'src/gototrack/gototrack-agent.service.ts',
    mutate: (s) => s.replace("method: 'manual'", "method: 'android_package'"),
    expect: ['14-agent-match-merchant'],
  },
  {
    id: 'P31',
    file: 'src/gototrack/gototrack-agent.service.ts',
    mutate: (s) =>
      s.replace(
        "        ? 'expired'\n        : 'active';",
        "        ? 'active'\n        : 'active';",
      ),
    expect: ['67-agent-timeline-expired-status'],
  },
  {
    id: 'P32',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '    if (settings.enabled !== undefined) {\n      update.enabled = settings.enabled;\n    }',
        '    if (false && settings.enabled !== undefined) {\n      update.enabled = settings.enabled;\n    }',
      ),
    expect: ['54-settings-upsert-full-create', '72-settings-post-enabled-only'],
  },
  {
    id: 'P33',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '    if (settings.notificationListenerEnabled !== undefined) {\n      update.notification_listener_enabled =\n        settings.notificationListenerEnabled;\n    }',
        '    if (false) {\n      update.notification_listener_enabled =\n        settings.notificationListenerEnabled;\n    }',
      ),
    expect: ['54-settings-upsert-full-create'],
  },
  {
    id: 'P34',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) =>
      s.replace(
        '    if (settings.screenshotRecoveryEnabled !== undefined) {\n      update.screenshot_recovery_enabled = settings.screenshotRecoveryEnabled;\n    }',
        '    if (false) {\n      update.screenshot_recovery_enabled = settings.screenshotRecoveryEnabled;\n    }',
      ),
    expect: ['90-settings-disable-screenshot-recovery'],
  },
  {
    id: 'P35',
    file: 'src/gototrack/gototrack.service.ts',
    mutate: (s) => {
      const marker = 'async searchPublicMerchants(';
      const start = s.indexOf(marker);
      if (start < 0) return null;
      const slice = s.slice(start);
      const next = slice.replace(
        '    if (!normalizedQuery) {\n      return merchants;\n    }',
        '    if (!normalizedQuery) {\n      return [];\n    }',
      );
      return next === slice ? null : s.slice(0, start) + next;
    },
    expect: ['63-merchants-search-empty-query'],
  },
];

function read(rel) {
  return readFileSync(path.join(api, rel), 'utf8');
}
function write(rel, body) {
  writeFileSync(path.join(api, rel), body, 'utf8');
}

function runSuite() {
  try {
    const out = execSync(`npm run test:mongo -w gogocash-api -- ${spec}`, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    });
    return { ok: true, out };
  } catch (error) {
    return { ok: false, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

function failedTests(output) {
  const names = [];
  for (const line of output.split('\n')) {
    const m = line.match(/^\s+●\s+(.+)$/);
    if (m) names.push(m[1].trim());
  }
  return names;
}

const backups = new Map();
const report = [];
const only = (process.env.GOTOTRACK_PROBE_ONLY ?? '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);
const probes =
  only.length > 0 ? PROBES.filter((probe) => only.includes(probe.id)) : PROBES;

try {
  for (const probe of probes) {
    if (probe.equivalent) {
      report.push({
        id: probe.id,
        status: 'EQUIVALENT',
        reason: 'toIso2Server uppercases 2-char values identically',
      });
      continue;
    }
    if (!backups.has(probe.file)) backups.set(probe.file, read(probe.file));
    const next = probe.mutate(read(probe.file));
    if (!next || next === read(probe.file)) {
      report.push({ id: probe.id, status: 'SKIPPED', reason: 'mutate noop' });
      continue;
    }
    write(probe.file, next);
    const run = runSuite();
    write(probe.file, backups.get(probe.file));
    if (run.ok) {
      report.push({ id: probe.id, status: 'SURVIVED', killedBy: [] });
      continue;
    }
    const fails = failedTests(run.out);
    const hit = probe.expect.filter((step) =>
      fails.some((name) => name.includes(step)),
    );
    report.push({
      id: probe.id,
      status: hit.length ? 'KILLED' : 'SURVIVED',
      killedBy: hit.length ? hit : fails.slice(0, 3),
    });
  }
} finally {
  for (const [rel, body] of backups) write(rel, body);
}

const survivors = report.filter((r) => r.status === 'SURVIVED');
const reportPath = path.join(tmpdir(), 'gototrack-recorded-probes-report.json');
writeFileSync(
  reportPath,
  JSON.stringify({ report, survivors: survivors.map((s) => s.id) }, null, 2),
);
console.error(`report: ${reportPath}`);
console.log(JSON.stringify(report, null, 2));
process.exit(survivors.length ? 1 : 0);

function digest(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * Copy HEAD into a throwaway worktree, run this script there, and delete the
 * worktree on the way out. Production files stay byte-for-byte as they were.
 */
async function runOutside() {
  const before = WATCHED.map((rel) => digest(path.join(root, rel)));
  const scratch = mkdtempSync(path.join(tmpdir(), 'gototrack-probes-'));
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    try {
      execFileSync('git', ['worktree', 'remove', '--force', scratch], {
        cwd: root,
        stdio: 'ignore',
      });
    } catch {
      rmSync(scratch, { recursive: true, force: true });
      try {
        execFileSync('git', ['worktree', 'prune'], {
          cwd: root,
          stdio: 'ignore',
        });
      } catch {
        // The worktree was already gone.
      }
    }
  };
  let child = null;
  const stopChild = () => {
    if (child?.pid && child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // The child already exited.
      }
    }
  };
  const onSignal = (signal) => {
    stopChild();
    remove();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    execFileSync('git', ['worktree', 'add', '--detach', scratch, 'HEAD'], {
      cwd: root,
      stdio: 'inherit',
    });
    for (const rel of ['node_modules', 'apps/api/node_modules']) {
      const from = path.join(root, rel);
      const to = path.join(scratch, rel);
      if (existsSync(from) && !existsSync(to)) symlinkSync(from, to, 'dir');
    }
    const code = await new Promise((resolve) => {
      child = spawn(
        process.execPath,
        [path.join(scratch, 'apps/api/scripts/gototrack-recorded-probes.mjs')],
        {
          cwd: scratch,
          stdio: 'inherit',
          detached: true,
          env: { ...process.env, GOTOTRACK_PROBE_INSIDE: '1' },
        },
      );
      child.on('error', () => resolve(1));
      child.on('exit', (status) => resolve(status ?? 1));
    });
    const after = WATCHED.map((rel) => digest(path.join(root, rel)));
    const mutated = before.some((hash, index) => hash !== after[index]);
    if (mutated) {
      console.error(
        'probe run changed production source in the original checkout',
      );
      return 1;
    }
    return code;
  } finally {
    stopChild();
    remove();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}
