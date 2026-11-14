#!/usr/bin/env node
'use strict';
/**
 * Which service runs the scheduled jobs, without printing a value (Neon move,
 * Stage 0, S0.11, #6348).
 *
 * Runs inside each production service container (`gogocash-api`,
 * `gogocash-worker`) through the production hand-off. For each switch it prints
 * a fixed word: `unset` (absent or blank), the exact word the gate compares
 * with, or `other`. Beside it, `effective` is `on` or `off` by the same rule the
 * gate in apps/api applies (file and line below). For the Telegram token it
 * prints `unset`, `placeholder` or `set`. The service name is printed only when
 * it is one of the known names.
 *
 * It reads six variables and nothing else, and never prints a value: every
 * output field is one of the fixed words in this file. Reads no file, opens no
 * connection, writes nothing.
 */

const KNOWN_SERVICES = Object.freeze([
  'gogocash-api',
  'gogocash-worker',
  'gogocash-api-preview',
]);

/** Absent and blank are the same to every gate below. */
function isUnset(raw) {
  return raw === undefined || raw === null || String(raw).trim() === '';
}

/**
 * A switch's word: `unset`, one of the exact words listed, or `other`. Exact
 * comparison, as the gates do; a value the gate would read differently (for
 * example ` FALSE `) shows as `other`, and `effective` says what the gate does
 * with it.
 */
function classify(raw, exactWords) {
  if (isUnset(raw)) return 'unset';
  return exactWords.includes(raw) ? raw : 'other';
}

/**
 * The switches and their gates. `effective` copies the gate's rule:
 * - CRON_ENABLED: off only at the literal `false`
 *   (apps/api/src/common/legacy-cron-gate.ts, isLegacyCronConfigured). When
 *   SCHEDULER_LOCK_ENABLED is `1` the gate also needs the scheduler lock, so a
 *   configured service shows `lock`: it runs the jobs only while it holds it.
 *   A blank value shows as `unset` here; the boot line calls it `(invalid)`.
 * - WITHDRAWALS_ENABLED: off only at the literal `false`
 *   (apps/api/src/withdraw/withdraw-gate.ts, isWithdrawalsEnabled).
 * - QUEST_TASK_V2_ENABLED: on only at `true`, ignoring case and spaces
 *   (apps/api/src/quest-task-engine/quest-task-v2-enabled.ts).
 * - SCHEDULER_LOCK_ENABLED: on only at the literal `1`
 *   (apps/api/src/common/legacy-cron-gate.ts, isSchedulerLockEnabled).
 * - TELEGRAM_POLLER_ENABLED: the poller runs where a real token is set unless
 *   this is the literal `false` (apps/api/src/common/telegram-poller-gate.ts).
 */
const SWITCHES = Object.freeze([
  {
    name: 'CRON_ENABLED',
    words: ['false', 'true'],
    effective: (raw, env) => {
      if (raw === 'false') return 'off';
      return env.SCHEDULER_LOCK_ENABLED === '1' ? 'lock' : 'on';
    },
  },
  {
    name: 'WITHDRAWALS_ENABLED',
    words: ['false', 'true'],
    effective: (raw) => (raw === 'false' ? 'off' : 'on'),
  },
  {
    name: 'QUEST_TASK_V2_ENABLED',
    words: ['false', 'true'],
    effective: (raw) =>
      typeof raw === 'string' && raw.trim().toLowerCase() === 'true' ? 'on' : 'off',
  },
  {
    name: 'SCHEDULER_LOCK_ENABLED',
    words: ['1', '0'],
    effective: (raw) => (raw === '1' ? 'on' : 'off'),
  },
  {
    name: 'TELEGRAM_POLLER_ENABLED',
    words: ['false', 'true'],
    effective: (raw, env) =>
      telegramToken(env.TELEGRAM_BOT_TOKEN) === 'set' && raw !== 'false' ? 'on' : 'off',
  },
]);

/** `unset`, `placeholder` or `set`: the same trim and sentinel as the gate. */
function telegramToken(raw) {
  if (isUnset(raw)) return 'unset';
  return String(raw).trim() === 'PLACEHOLDER' ? 'placeholder' : 'set';
}

function describeSwitches(env) {
  const service = KNOWN_SERVICES.includes(env.RAILWAY_SERVICE_NAME)
    ? env.RAILWAY_SERVICE_NAME
    : isUnset(env.RAILWAY_SERVICE_NAME)
      ? 'unset'
      : 'other';
  const switches = {};
  for (const s of SWITCHES) {
    const raw = env[s.name];
    switches[s.name] = { state: classify(raw, s.words), effective: s.effective(raw, env) };
  }
  return {
    section: 'switches',
    service,
    switches,
    TELEGRAM_BOT_TOKEN: telegramToken(env.TELEGRAM_BOT_TOKEN),
  };
}

module.exports = { SWITCHES, classify, telegramToken, describeSwitches };

if (require.main === module) {
  console.log(JSON.stringify(describeSwitches(process.env)));
}
