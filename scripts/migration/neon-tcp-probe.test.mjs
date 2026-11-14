import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { parseTarget, percentile, probeHost, summarize } from './neon-tcp-probe.mjs';

test('percentile uses the nearest-rank rule on unsorted input', () => {
  const values = [9, 1, 5, 3, 7, 2, 8, 4, 6, 10];
  assert.equal(percentile(values, 50), 5);
  assert.equal(percentile(values, 95), 10);
  assert.equal(percentile(values, 100), 10);
  assert.equal(percentile(values, 10), 1);
});

test('percentile of one value is that value, of no value is null', () => {
  assert.equal(percentile([4.2], 50), 4.2);
  assert.equal(percentile([4.2], 95), 4.2);
  assert.equal(percentile([], 50), null);
});

test('percentile does not reorder the caller array', () => {
  const values = [3, 1, 2];
  percentile(values, 50);
  assert.deepEqual(values, [3, 1, 2]);
});

test('percentile refuses a rank outside 0 to 100', () => {
  assert.throws(() => percentile([1], -1), RangeError);
  assert.throws(() => percentile([1], 101), RangeError);
  assert.throws(() => percentile([1], Number.NaN), RangeError);
});

test('summarize reports samples, failures, p50, p95 and maximum', () => {
  const out = summarize({
    host: 'h.example',
    port: 443,
    family: 'IPv4',
    samples: [3, 1, 2, 10],
    failures: 1,
  });
  assert.deepEqual(out, {
    host: 'h.example',
    port: 443,
    family: 'IPv4',
    samples: 4,
    failures: 1,
    p50_ms: 2,
    p95_ms: 10,
    max_ms: 10,
  });
});

test('parseTarget accepts host:port', () => {
  assert.deepEqual(parseTarget('cloudflare.com:443'), { host: 'cloudflare.com', port: 443 });
  assert.deepEqual(parseTarget('ep-a-b-pooler.ap-southeast-1.aws.neon.tech:5432'), {
    host: 'ep-a-b-pooler.ap-southeast-1.aws.neon.tech',
    port: 5432,
  });
  assert.deepEqual(parseTarget('127.0.0.1:1'), { host: '127.0.0.1', port: 1 });
  assert.deepEqual(parseTarget('[::1]:5432'), { host: '::1', port: 5432 });
});

test('parseTarget refuses a malformed argument', () => {
  const bad = [
    '',
    'cloudflare.com',
    'cloudflare.com:',
    ':443',
    'cloudflare.com:0',
    'cloudflare.com:65536',
    'cloudflare.com:44a',
    'cloudflare.com:-1',
    'cloudflare.com:443:1',
    'a b:443',
    'cloudflare.com/path:443',
    '[::1]',
    '::1:5432',
  ];
  for (const arg of bad) {
    assert.throws(() => parseTarget(arg), /host:port/, `should refuse ${JSON.stringify(arg)}`);
  }
});

test('parseTarget refuses a connection string so a credential is never accepted', () => {
  assert.throws(() => parseTarget('postgres://user:secret@host.example:5432/db'), /host:port/);
  assert.throws(() => parseTarget('user:secret@host.example:5432'), /host:port/);
  assert.throws(() => parseTarget('host.example:5432?sslmode=require'), /host:port/);
});

test('parseTarget error never repeats the argument', () => {
  assert.throws(
    () => parseTarget('user:hunter2@host.example:5432'),
    (error) => !String(error.message).includes('hunter2'),
  );
});

test('probeHost against a loopback listener counts only the post warm-up connections', async () => {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const out = await probeHost(
      { host: '127.0.0.1', port },
      { attempts: 8, warmup: 3, gapMs: 1, timeoutMs: 1000 },
    );
    assert.equal(out.samples + out.failures, 5);
    assert.equal(out.failures, 0);
    assert.equal(out.family, 'IPv4');
    assert.ok(out.p50_ms >= 0 && out.p95_ms >= out.p50_ms && out.max_ms >= out.p95_ms);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('probeHost counts a refused connection as a failure, not a sample', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const out = await probeHost(
    { host: '127.0.0.1', port },
    { attempts: 4, warmup: 1, gapMs: 1, timeoutMs: 1000 },
  );
  assert.equal(out.samples, 0);
  assert.equal(out.failures, 3);
  assert.equal(out.p50_ms, null);
});
