#!/usr/bin/env node
/**
 * Tripwire: warn before the Expo **Free** plan's 15 iOS + 15 Android monthly
 * cloud-build quota is exhausted.
 *
 * WHY THIS EXISTS. `knowledge/practice/cost-budget.md` shipped this cliff as a
 * documented manual check, on the stated premise that "there is no data source
 * for either counter ... the `eas` CLI exposes no usage or billing command".
 * That is right about MAU and about dollars, and wrong about this counter. The
 * build-quota cliff does not need a billing endpoint — it needs a build COUNT,
 * and `eas build:list --json` is exactly that. The MAU cliff genuinely has no
 * reachable source and stays a manual check.
 *
 * WHY IT COUNTS EVERY RECORD. `eas build --local` creates no build record at
 * all (measured 2026-09-03: a local run produced a signed APK and moved the
 * remote versionCode 99 -> 100, while `build:list` gained nothing and the
 * September counters held at iOS 2 / Android 5). So every record this reads is
 * a cloud build, which is precisely the population the 15+15 quota governs.
 *
 * WHY FAILED BUILDS STILL COUNT. Whether Expo refunds an ERRORED or CANCELED
 * build against the monthly allowance is undocumented. A tripwire that guesses
 * "refunded" reports headroom that may not exist, so this counts every record
 * and says so. Overcounting warns early; undercounting warns never.
 *
 * THE TRAP THIS IS BUILT AROUND: `--limit` caps at 50 and returns an EMPTY
 * result rather than an error when exceeded, and a full page of 50 may simply
 * be truncated. A truncated page undercounts, and an undercount is
 * indistinguishable from headroom. When the page could be hiding older
 * same-month builds this reports `unknown` and exits non-zero, because "I
 * cannot see the whole month" must never render as "you are fine".
 *
 * RECONCILIATION MODE (`--baseline`). This also answers Task 1 Step 3 of the
 * EAS cost plan, which asks whether `eas build --local` draws against the
 * 15+15 allowance. That question cannot be settled by this list alone, and the
 * reason is the same fact that makes the list trustworthy for quota: local
 * builds create no record, so `build:list` counts CLOUD builds and nothing
 * else. A local build can never make this number move.
 *
 * That is what makes the comparison sharp rather than useless. This number is
 * the exact count of builds Expo has a record for. If the Billing → Usage
 * counter for the same month reads HIGHER, the difference cannot be cloud
 * builds — it is local builds being charged against quota. If the two agree,
 * local builds are not drawing quota.
 *
 * So the founder's dashboard read stops being "did the number go up?" — which
 * any cloud build in the interval would confound — and becomes "does the
 * dashboard exceed this record count?", which nothing else explains.
 *
 * Usage:
 *   node scripts/eas-build-quota-check.mjs            # live, queries eas-cli
 *   node scripts/eas-build-quota-check.mjs --json
 *   node scripts/eas-build-quota-check.mjs --baseline scripts/eas-build-quota-baseline.json
 *   npm run cost:eas-build-quota
 *   npm run cost:eas-build-quota:reconcile
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Expo Free: 15 per platform per calendar month. Starter is unmetered here. */
export const FREE_MONTHLY_LIMITS = Object.freeze({ IOS: 15, ANDROID: 15 });

/** Warn at 60%, matching the MAU tripwire in cost-budget.md. */
export const WARN_FRACTION = 0.6;

/** `eas build:list --limit` rejects anything above this by returning nothing. */
export const EAS_LIST_LIMIT_MAX = 50;

/** First instant of `date`'s UTC calendar month, as an ISO string. */
export function monthStartUtc(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
}

/**
 * Decide whether the returned page can be trusted to contain the whole month.
 *
 * A page shorter than the limit saw everything there was. A FULL page is only
 * trustworthy if its oldest record predates the month start — that proves the
 * month is fully enclosed by the page rather than clipped by it.
 */
export function pageCoversMonth(builds, { limit, monthStart }) {
  if (builds.length < limit) return true;
  const oldest = builds.reduce((a, b) => (a.createdAt <= b.createdAt ? a : b));
  return oldest.createdAt < monthStart;
}

/**
 * Pure core. `builds` is the raw `eas build:list --json` array; `now` is
 * injected so this is testable and so a resumed run cannot drift.
 */
export function summarizeBuildQuota(builds, { now, limits = FREE_MONTHLY_LIMITS, listLimit = EAS_LIST_LIMIT_MAX } = {}) {
  const monthStart = monthStartUtc(now);
  const inMonth = builds.filter((b) => b.createdAt >= monthStart);
  const covered = pageCoversMonth(builds, { limit: listLimit, monthStart });

  const platforms = Object.entries(limits).map(([platform, limit]) => {
    const count = inMonth.filter((b) => b.platform === platform).length;
    const fraction = count / limit;
    let status;
    if (!covered) status = 'unknown';
    else if (count >= limit) status = 'over';
    else if (fraction >= WARN_FRACTION) status = 'warn';
    else status = 'ok';
    return { platform, count, limit, remaining: Math.max(0, limit - count), fraction, status };
  });

  const worst = platforms.some((p) => p.status === 'unknown')
    ? 'unknown'
    : platforms.some((p) => p.status === 'over')
      ? 'over'
      : platforms.some((p) => p.status === 'warn')
        ? 'warn'
        : 'ok';

  return { monthStart, covered, platforms, status: worst };
}

/**
 * Compare a live summary against a recorded baseline.
 *
 * `drift` is per-platform cloud-build activity since the baseline was taken.
 * Any non-zero drift means real cloud builds happened in the interval, which
 * does NOT implicate local builds — it just means the interval was not quiet.
 * The reconciliation verdict is deliberately expressed against the *record
 * count*, not against the drift, because that is the comparison the dashboard
 * can actually settle.
 */
export function compareToBaseline(summary, baseline) {
  if (baseline.monthStart !== summary.monthStart) {
    return {
      comparable: false,
      reason: `baseline is for month ${baseline.monthStart}, live read is ${summary.monthStart}`,
      drift: [],
    };
  }
  const drift = summary.platforms.map((p) => {
    const was = baseline.platforms[p.platform];
    return {
      platform: p.platform,
      baseline: was,
      now: p.count,
      delta: typeof was === 'number' ? p.count - was : null,
    };
  });
  return {
    comparable: true,
    quiet: drift.every((d) => d.delta === 0),
    drift,
    recordCount: Object.fromEntries(summary.platforms.map((p) => [p.platform, p.count])),
  };
}

export function formatReconciliation(summary, comparison, baseline) {
  if (!comparison.comparable) {
    return `Cannot reconcile: ${comparison.reason}.\nRe-capture the baseline for the current month.`;
  }
  const lines = [
    `Reconciliation against baseline captured ${baseline.capturedAt}`,
    '',
  ];
  for (const d of comparison.drift) {
    const sign = d.delta > 0 ? `+${d.delta}` : String(d.delta);
    lines.push(`  ${d.platform.padEnd(8)} baseline ${d.baseline} → now ${d.now}  (${sign} cloud builds)`);
  }
  lines.push(
    '',
    comparison.quiet
      ? '  No cloud builds since the baseline. The interval was quiet.'
      : '  Cloud builds occurred in this interval. That is normal and does NOT',
  );
  if (!comparison.quiet) lines.push('  implicate local builds — local builds never appear here.');
  lines.push(
    '',
    '  NOW COMPARE against Expo Billing → Usage for the same month:',
    ...summary.platforms.map((p) => `    ${p.platform.padEnd(8)} record count = ${p.count}`),
    '',
    '  dashboard == record count  → local builds do NOT draw quota (proceed)',
    '  dashboard >  record count  → the excess IS local builds drawing quota',
    '  dashboard <  record count  → usage lag; re-read after the 24h window',
  );
  return lines.join('\n');
}

/** Live read. Kept out of the pure core so tests never shell out. */
export function fetchBuilds({ cwd = 'apps/app', limit = EAS_LIST_LIMIT_MAX } = {}) {
  const raw = execFileSync(
    'npx',
    ['eas-cli', 'build:list', '--limit', String(limit), '--json', '--non-interactive'],
    { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('eas build:list did not return an array');
  return parsed;
}

export function formatReport(summary) {
  const lines = [`EAS cloud build quota — month starting ${summary.monthStart}`];
  for (const p of summary.platforms) {
    const pct = Math.round(p.fraction * 100);
    lines.push(
      `  ${p.platform.padEnd(8)} ${String(p.count).padStart(2)}/${p.limit}  ${String(pct).padStart(3)}%  ${p.status.toUpperCase()}`,
    );
  }
  if (!summary.covered) {
    lines.push(
      '',
      `  UNKNOWN: the ${EAS_LIST_LIMIT_MAX}-record page may be hiding older same-month`,
      '  builds, so these counts are a floor, not a total. Not reporting headroom.',
    );
  }
  return lines.join('\n');
}

function main(argv) {
  const asJson = argv.includes('--json');
  const baselineIdx = argv.indexOf('--baseline');
  let builds;
  try {
    builds = fetchBuilds();
  } catch (error) {
    console.error(`[eas-build-quota] could not read builds: ${error.message}`);
    return 2;
  }
  const summary = summarizeBuildQuota(builds, { now: new Date() });

  if (baselineIdx !== -1) {
    const path = argv[baselineIdx + 1];
    if (!path) {
      console.error('[eas-build-quota] --baseline needs a file path');
      return 2;
    }
    let baseline;
    try {
      baseline = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      console.error(`[eas-build-quota] could not read baseline: ${error.message}`);
      return 2;
    }
    const comparison = compareToBaseline(summary, baseline);
    console.log(
      asJson
        ? JSON.stringify({ summary, baseline, comparison }, null, 2)
        : `${formatReport(summary)}\n\n${formatReconciliation(summary, comparison, baseline)}`,
    );
    if (!comparison.comparable) return 2;
    return summary.status === 'ok' || summary.status === 'warn' ? 0 : 1;
  }

  console.log(asJson ? JSON.stringify(summary, null, 2) : formatReport(summary));
  return summary.status === 'ok' || summary.status === 'warn' ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
