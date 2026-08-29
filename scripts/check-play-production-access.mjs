#!/usr/bin/env node
/**
 * Guard: refuse an Android store submission aimed at a Play track the developer
 * account cannot write to yet.
 *
 * WHY THIS EXISTS (#1793). `eas submit --platform android --profile production`
 * failed on 0.6.0 and again on 0.7.0 with:
 *
 *   Google Api Error: Invalid request - Precondition check failed.  (x5 retries)
 *
 * Same service account, same command shape, and the internal track accepted the
 * identical binary both times. The Play Console readback on 2026-08-14 (#1805)
 * found the cause: this is a PERSONAL developer account, so Play requires a
 * closed test with 12 testers opted in for 14 continuous days, followed by an
 * approved production-access application, before the production track accepts an
 * API write at all. `Precondition check failed` is Play's generic answer to
 * "that track is not open to you" — it names no field, which is why two release
 * cycles were spent ruling out the binary, the credentials, and the retry count.
 *
 * The gate is executable rather than a paragraph beside the command because the
 * paragraph is what failed twice. It also refuses to open on the tester clock
 * alone: 14 elapsed days is a precondition of APPLYING, not a grant. Reading the
 * countdown as permission would reproduce the identical failure on a date that
 * merely looks eligible.
 *
 * Usage (fail-closed; exits 1 when the lane is blocked):
 *   node scripts/check-play-production-access.mjs --profile production
 *   node scripts/check-play-production-access.mjs --profile production-closed
 *   npm run store-release:play-production-gate -- --profile production
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Play tracks that are visible to the public and therefore access-gated. */
const ACCESS_GATED_TRACKS = Object.freeze(['production']);

/**
 * Live Play Console readback, transcribed by a human on the date shown. The repo
 * has no Play API credentials — EAS holds the service account — so this receipt
 * is an attested observation, not a query result. It carries its own date and
 * provenance for exactly that reason.
 *
 * Flip `status` to `granted` and add `grantedOn` only after Play actually grants
 * production access. Elapsed days never justify the flip. Public listing with
 * Install is that grant — not the tester clock.
 */
export const PLAY_PRODUCTION_ACCESS = Object.freeze({
  status: 'granted',
  grantedOn: '2026-08-22',
  readbackOn: '2026-08-29',
  listingUrl: 'https://play.google.com/store/apps/details?id=co.gogocash.app',
  source:
    'Public Play listing verified 2026-08-29 (#1857 / GGC-252): ' +
    'https://play.google.com/store/apps/details?id=co.gogocash.app ' +
    'shows Install and Updated Aug 22, 2026. Founder: production track live. ' +
    'Historical clock: Play Console readback 2026-08-14 for issue #1793, recorded in #1805.',
});

function parseIsoDate(value, label) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) {
    throw new Error(`${label} must be an ISO date (YYYY-MM-DD), got: ${value}`);
  }
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed)) {
    throw new Error(`${label} is not a real date: ${value}`);
  }
  return parsed;
}

function toIsoDate(epochMs) {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/**
 * Project when the production-access APPLICATION becomes available, from the
 * dated readback rather than a number copied into prose.
 *
 * Three runbooks hand-copied "11 days remaining" on 2026-08-14. By the next
 * morning all three were wrong and none of them could tell. Computing from the
 * readback date means the countdown is right on every day it is read.
 */
export function projectEligibility(receipt, today) {
  const readbackMs = parseIsoDate(receipt.readbackOn, 'readbackOn');
  const todayMs = parseIsoDate(today, 'today');

  // Play counts CONTINUOUS days: dropping below the required tester count resets
  // the counter. A projection built on a broken cohort is fiction, so refuse to
  // produce one rather than print a reassuring date.
  if (receipt.optedInTesters < receipt.requiredTesters) {
    throw new Error(
      `Only ${receipt.optedInTesters} of ${receipt.requiredTesters} required testers are opted in. ` +
        'Play counts continuous days, so the 14-day clock has restarted — ' +
        're-read the Play Console before projecting any date.',
    );
  }

  const daysStillNeeded = Math.max(
    0,
    receipt.requiredContinuousDays - receipt.continuousDaysAtReadback,
  );
  const earliestMs = readbackMs + daysStillNeeded * MS_PER_DAY;
  const elapsedSinceReadback = Math.floor((todayMs - readbackMs) / MS_PER_DAY);

  return {
    daysStillNeededAtReadback: daysStillNeeded,
    earliestApplicationDate: toIsoDate(earliestMs),
    projectionElapsed: todayMs >= earliestMs,
    remainingDays: Math.max(0, daysStillNeeded - elapsedSinceReadback),
  };
}

function readSubmitConfig() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const easJsonPath = path.resolve(scriptDir, '../apps/app/eas.json');
  return JSON.parse(fs.readFileSync(easJsonPath, 'utf8')).submit ?? {};
}

/**
 * Resolve the Play track a submit profile actually writes to.
 *
 * Discovered from `eas.json`, never enumerated. `production-gogopass` already
 * targets `track: "production"` today, and a gate listing only the profile
 * literally named "production" would wave it into the same failure — as would
 * any public track added tomorrow.
 */
export function resolveAndroidTrack(profile, submitConfig) {
  const entry = submitConfig[profile];
  if (!entry) {
    throw new Error(
      `Unknown submit profile "${profile}" — it has no entry in apps/app/eas.json. ` +
        `Known profiles: ${Object.keys(submitConfig).join(', ')}.`,
    );
  }
  const track = entry.android?.track;
  if (!track) {
    throw new Error(
      `Submit profile "${profile}" declares no android track in apps/app/eas.json.`,
    );
  }
  return track;
}

/**
 * Decide whether one exact submit invocation can succeed right now.
 *
 * Returns a verdict rather than throwing for a blocked lane: "you may not run
 * this yet" is a normal answer here, while a malformed receipt or an unknown
 * profile is a broken input and throws.
 */
export function evaluatePlaySubmitGate({
  platform,
  profile,
  receipt = PLAY_PRODUCTION_ACCESS,
  submitConfig = readSubmitConfig(),
  today,
}) {
  const track = resolveAndroidTrack(profile, submitConfig);
  const normalizedPlatform = String(platform ?? '').toLowerCase();

  // Only an explicit `ios` is exempt, never "anything that is not android".
  // `--platform all` reaches Play too, and an unset or misspelled platform must
  // land on the strict side of the gate rather than the lenient one. The App
  // Store lane stays runnable: `--platform ios --profile production` put build 20
  // into App Review on 2026-08-14.
  if (normalizedPlatform === 'ios') {
    return {
      allowed: true,
      platform: normalizedPlatform,
      profile,
      reason: 'Play track access gates Android only; iOS is unaffected.',
      track,
    };
  }

  if (!ACCESS_GATED_TRACKS.includes(track)) {
    return {
      allowed: true,
      platform: normalizedPlatform,
      profile,
      reason: `Track "${track}" is not access-gated — this lane is open.`,
      track,
    };
  }

  if (receipt.status === 'granted') {
    if (!ISO_DATE_PATTERN.test(receipt.grantedOn ?? '')) {
      // An un-dated grant is an unverifiable claim, and opening the only gate
      // standing between the repo and a five-retry failure on an unsourced
      // string is worse than no gate, because it reads as verified.
      throw new Error(
        'Receipt claims production access is granted but carries no `grantedOn` date. ' +
          'Record the Play Console grant date before the gate will open.',
      );
    }
    return {
      allowed: true,
      grantedOn: receipt.grantedOn,
      platform: normalizedPlatform,
      profile,
      reason: `Play granted production access on ${receipt.grantedOn}.`,
      track,
    };
  }

  if (receipt.status !== 'gated') {
    throw new Error(
      `Receipt status must be "gated" or "granted", got: ${receipt.status}`,
    );
  }

  const projection = projectEligibility(receipt, today);
  const clock = projection.projectionElapsed
    ? `The projected ${receipt.requiredContinuousDays}-day tester clock (earliest ${projection.earliestApplicationDate}) has elapsed, but elapsed days are not access`
    : `The tester clock still has ~${projection.remainingDays} day(s) to run (earliest ${projection.earliestApplicationDate})`;

  return {
    allowed: false,
    platform: normalizedPlatform,
    profile,
    projection,
    reason:
      `Play has not granted production-track access to this account ` +
      `(readback ${receipt.readbackOn}). Submitting profile "${profile}" to track ` +
      `"${track}" returns "Google Api Error: Invalid request - Precondition check failed." ` +
      `regardless of the binary, the credentials, or the retry count. ${clock}: Play ` +
      `also requires a submitted production-access application and provider approval. ` +
      `Use --profile production-closed for the closed alpha track until the grant is ` +
      `recorded in scripts/check-play-production-access.mjs.`,
    track,
  };
}

function parseArgs(argv) {
  const args = { platform: 'android', profile: '' };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--profile') args.profile = argv[++index] ?? '';
    else if (flag === '--platform') args.platform = argv[++index] ?? '';
    else throw new Error(`Unknown argument: ${flag}`);
  }
  if (!args.profile) {
    throw new Error(
      'Usage: node scripts/check-play-production-access.mjs --profile <name> [--platform android|ios]',
    );
  }
  return args;
}

function main(argv = process.argv.slice(2)) {
  const { platform, profile } = parseArgs(argv);
  const verdict = evaluatePlaySubmitGate({
    platform,
    profile,
    today: new Date().toISOString().slice(0, 10),
  });

  if (verdict.allowed) {
    console.log(
      `[check-play-production-access] OK — ${platform}/${profile} targets track "${verdict.track}". ${verdict.reason}`,
    );
    return;
  }

  console.error(`[check-play-production-access] BLOCKED — ${verdict.reason}`);
  process.exitCode = 1;
}

const isDirectRun =
  process.argv[1] &&
  process.argv[1].endsWith('check-play-production-access.mjs');
if (isDirectRun) {
  try {
    main();
  } catch (error) {
    console.error(`[check-play-production-access] ${error.message}`);
    process.exitCode = 1;
  }
}
