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
 * Usage:
 *   node scripts/eas-build-quota-check.mjs            # live, queries eas-cli
 *   node scripts/eas-build-quota-check.mjs --json
 *   npm run cost:eas-build-quota
 */

import { execFileSync } from 'node:child_process';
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
  let builds;
  try {
    builds = fetchBuilds();
  } catch (error) {
    console.error(`[eas-build-quota] could not read builds: ${error.message}`);
    return 2;
  }
  const summary = summarizeBuildQuota(builds, { now: new Date() });
  console.log(asJson ? JSON.stringify(summary, null, 2) : formatReport(summary));
  return summary.status === 'ok' || summary.status === 'warn' ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
