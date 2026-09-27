import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * scripts/ota-update-staging.sh publishes with `--environment preview`, so the
 * bundle bakes the shell environment overlaid by the EAS "preview"
 * environment; eas.json build-profile `env` is never read by `eas update`.
 * The staging channel serves the preview profile (Launch V2 "1") and the
 * closedtest / staging-gogopass profiles ("0"), so the script must refuse to
 * guess which one ships. A stub `eas` on PATH records every call; nothing
 * here reaches EAS.
 */

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ota-update-staging.sh');

const FAKE_EAS = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_EAS_LOG"
if [ "$1" = "env:exec" ]; then
  if [ -n "\${FAKE_EAS_EXEC_FAIL:-}" ]; then
    echo "network error" >&2
    exit 3
  fi
  if [ -n "\${FAKE_EAS_PREVIEW_LAUNCH_V2:-}" ]; then
    EXPO_PUBLIC_ENABLE_LAUNCH_V2="$FAKE_EAS_PREVIEW_LAUNCH_V2"
    export EXPO_PUBLIC_ENABLE_LAUNCH_V2
  fi
  exec sh -c "$3"
fi
exit 0
`;

let dir;
let logPath;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ota-staging-test-'));
  logPath = path.join(dir, 'eas.log');
  writeFileSync(logPath, '');
  const easPath = path.join(dir, 'eas');
  writeFileSync(easPath, FAKE_EAS);
  chmodSync(easPath, 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(extraEnv = {}) {
  const env = { ...process.env };
  delete env.EXPO_PUBLIC_ENABLE_LAUNCH_V2;
  delete env.FAKE_EAS_PREVIEW_LAUNCH_V2;
  delete env.FAKE_EAS_EXEC_FAIL;
  Object.assign(env, {
    PATH: `${dir}${path.delimiter}${process.env.PATH}`,
    EXPO_TOKEN: 'placeholder-not-a-token',
    FAKE_EAS_LOG: logPath,
    ...extraEnv,
  });
  const result = spawnSync('bash', [SCRIPT, 'test publish'], { env, encoding: 'utf8' });
  const calls = readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  return { ...result, calls, output: `${result.stdout}${result.stderr}` };
}

function publishCalls(calls) {
  return calls.filter((line) => line.startsWith('update '));
}

describe('ota-update-staging.sh Launch V2 guard', () => {
  it('refuses to publish when EXPO_PUBLIC_ENABLE_LAUNCH_V2 is unset, before touching EAS', () => {
    const result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.output, /EXPO_PUBLIC_ENABLE_LAUNCH_V2/);
    assert.deepEqual(result.calls, []);
  });

  for (const value of ['', 'true', 'on', '01']) {
    it(`refuses a value that is not exactly 0 or 1 (${JSON.stringify(value)})`, () => {
      const result = run({ EXPO_PUBLIC_ENABLE_LAUNCH_V2: value });
      assert.notEqual(result.status, 0);
      assert.deepEqual(result.calls, []);
    });
  }

  for (const value of ['0', '1']) {
    it(`publishes to staging with the preview environment and says ${value} ships`, () => {
      const result = run({ EXPO_PUBLIC_ENABLE_LAUNCH_V2: value });
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, new RegExp(`EXPO_PUBLIC_ENABLE_LAUNCH_V2=${value}`));
      const publishes = publishCalls(result.calls);
      assert.equal(publishes.length, 1);
      assert.match(publishes[0], /--channel staging/);
      assert.match(publishes[0], /--environment preview/);
      // The effective value is proven against the same EAS environment first.
      const execIndex = result.calls.findIndex((line) => line.startsWith('env:exec preview '));
      assert.ok(execIndex > -1, 'must read the effective value from the preview environment');
      assert.ok(execIndex < result.calls.indexOf(publishes[0]));
    });
  }

  it('refuses when the EAS preview environment would override the shell value', () => {
    const result = run({
      EXPO_PUBLIC_ENABLE_LAUNCH_V2: '0',
      FAKE_EAS_PREVIEW_LAUNCH_V2: '1',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /preview/);
    assert.match(result.output, /1/);
    assert.deepEqual(publishCalls(result.calls), []);
  });

  it('refuses when the effective value cannot be read from EAS', () => {
    const result = run({ EXPO_PUBLIC_ENABLE_LAUNCH_V2: '1', FAKE_EAS_EXEC_FAIL: '1' });
    assert.notEqual(result.status, 0);
    assert.deepEqual(publishCalls(result.calls), []);
  });

  it('publishes when the EAS preview environment agrees with the shell value', () => {
    const result = run({
      EXPO_PUBLIC_ENABLE_LAUNCH_V2: '1',
      FAKE_EAS_PREVIEW_LAUNCH_V2: '1',
    });
    assert.equal(result.status, 0, result.output);
    assert.equal(publishCalls(result.calls).length, 1);
  });
});
