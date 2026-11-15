/**
 * Tests for prod-switches.cjs (#6348). The `effective` column is compared with
 * the real gate functions in apps/api, so a gate that changes its rule fails
 * here instead of being misreported on production.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
const { SWITCHES, classify, telegramToken, describeSwitches } = require('./prod-switches.cjs');

const cronGate = await import(path.join(repo, 'apps/api/src/common/legacy-cron-gate.ts'));
const withdrawGate = await import(path.join(repo, 'apps/api/src/withdraw/withdraw-gate.ts'));
const telegramGate = await import(path.join(repo, 'apps/api/src/common/telegram-poller-gate.ts'));
const questGate = await import(
  path.join(repo, 'apps/api/src/quest-task-engine/quest-task-v2-enabled.ts')
);

const RAW_VALUES = [
  undefined,
  '',
  '   ',
  'false',
  'true',
  'FALSE',
  ' false ',
  'TRUE',
  ' true ',
  '0',
  '1',
  'yes',
  'off',
];
const onOff = (b) => (b ? 'on' : 'off');

test('the switch list is the four in the ticket plus the scheduler lock', () => {
  assert.deepEqual(
    SWITCHES.map((s) => s.name).sort(),
    [
      'CRON_ENABLED',
      'QUEST_TASK_V2_ENABLED',
      'SCHEDULER_LOCK_ENABLED',
      'TELEGRAM_POLLER_ENABLED',
      'WITHDRAWALS_ENABLED',
    ],
  );
});

test('effective matches the real gates for every spelling', () => {
  const byName = Object.fromEntries(SWITCHES.map((s) => [s.name, s]));
  for (const raw of RAW_VALUES) {
    assert.equal(
      byName.CRON_ENABLED.effective(raw, {}),
      onOff(cronGate.isLegacyCronConfigured(raw ?? '')),
      `CRON_ENABLED=${JSON.stringify(raw)}`,
    );
    for (const lock of [undefined, '0', '1', 'true']) {
      const configured = cronGate.isLegacyCronConfigured(raw ?? '');
      const expected = !configured ? 'off' : cronGate.isSchedulerLockEnabled(lock ?? '') ? 'lock' : 'on';
      assert.equal(
        byName.CRON_ENABLED.effective(raw, { SCHEDULER_LOCK_ENABLED: lock }),
        expected,
        `CRON_ENABLED=${JSON.stringify(raw)} lock=${JSON.stringify(lock)}`,
      );
    }
    assert.equal(
      byName.WITHDRAWALS_ENABLED.effective(raw, {}),
      onOff(withdrawGate.isWithdrawalsEnabled(raw ?? '')),
      `WITHDRAWALS_ENABLED=${JSON.stringify(raw)}`,
    );
    assert.equal(
      byName.QUEST_TASK_V2_ENABLED.effective(raw, {}),
      onOff(questGate.isQuestTaskV2Enabled({ QUEST_TASK_V2_ENABLED: raw })),
      `QUEST_TASK_V2_ENABLED=${JSON.stringify(raw)}`,
    );
    assert.equal(
      byName.SCHEDULER_LOCK_ENABLED.effective(raw, {}),
      onOff(cronGate.isSchedulerLockEnabled(raw ?? '')),
      `SCHEDULER_LOCK_ENABLED=${JSON.stringify(raw)}`,
    );
    for (const token of [undefined, '', ' PLACEHOLDER ', 'PLACEHOLDER', 'real-token']) {
      const env = { TELEGRAM_BOT_TOKEN: token, TELEGRAM_POLLER_ENABLED: raw };
      assert.equal(
        byName.TELEGRAM_POLLER_ENABLED.effective(raw, env),
        onOff(telegramGate.isTelegramPollerEnabled(env)),
        `TELEGRAM token=${JSON.stringify(token)} poller=${JSON.stringify(raw)}`,
      );
    }
  }
});

test('classify gives only fixed words', () => {
  assert.equal(classify(undefined, ['false']), 'unset');
  assert.equal(classify('  ', ['false']), 'unset');
  assert.equal(classify('false', ['false', 'true']), 'false');
  assert.equal(classify(' false', ['false', 'true']), 'other');
  assert.equal(classify('s3cr3t', ['false', 'true']), 'other');
  assert.equal(telegramToken(undefined), 'unset');
  assert.equal(telegramToken(' PLACEHOLDER '), 'placeholder');
  assert.equal(telegramToken('123:abc'), 'set');
});

test('the service name is printed only when it is a known one', () => {
  assert.equal(describeSwitches({ RAILWAY_SERVICE_NAME: 'gogocash-worker' }).service, 'gogocash-worker');
  assert.equal(describeSwitches({ RAILWAY_SERVICE_NAME: 'secret-name' }).service, 'other');
  assert.equal(describeSwitches({}).service, 'unset');
});

test('run as a script, a planted value never reaches the output', () => {
  const planted = 'PLANTED-9f3c1e-value';
  const env = {
    PATH: process.env.PATH,
    RAILWAY_SERVICE_NAME: `svc-${planted}`,
    CRON_ENABLED: planted,
    WITHDRAWALS_ENABLED: 'false',
    QUEST_TASK_V2_ENABLED: ` ${planted} `,
    SCHEDULER_LOCK_ENABLED: planted,
    TELEGRAM_POLLER_ENABLED: planted,
    TELEGRAM_BOT_TOKEN: `123456:${planted}`,
  };
  const out = execFileSync(process.execPath, [path.join(here, 'prod-switches.cjs')], {
    env,
    encoding: 'utf8',
  });
  assert.ok(!out.includes(planted), 'a planted value was printed');
  assert.ok(!out.includes('9f3c1e'), 'part of a planted value was printed');
  const line = JSON.parse(out.trim());
  assert.equal(line.service, 'other');
  assert.deepEqual(line.switches.CRON_ENABLED, { state: 'other', effective: 'on' });
  assert.deepEqual(line.switches.WITHDRAWALS_ENABLED, { state: 'false', effective: 'off' });
  assert.deepEqual(line.switches.TELEGRAM_POLLER_ENABLED, { state: 'other', effective: 'on' });
  assert.equal(line.TELEGRAM_BOT_TOKEN, 'set');
  // Every leaf is a fixed word.
  const words = new Set(['unset', 'other', 'on', 'off', 'lock', 'false', 'true', '1', '0', 'set', 'placeholder', 'switches']);
  const leaves = [];
  const walk = (v) => (typeof v === 'object' ? Object.values(v).forEach(walk) : leaves.push(v));
  walk(line);
  for (const leaf of leaves) assert.ok(words.has(leaf), `unexpected output word ${leaf}`);
});
