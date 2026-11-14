#!/usr/bin/env node
/**
 * TCP round-trip probe (Neon move, Stage 0, S0.2a, #6339).
 *
 * A TCP connect is one network round trip, so the median connect time to a
 * host and port is the network round trip from where this file runs. Nothing
 * is sent after the connect: no login, no query, no credential.
 *
 * Usage:
 *   node neon-tcp-probe.mjs host:port [host:port ...]
 *
 * For each target it resolves the name once, then opens 300 connections one
 * after another, 50 ms apart. Each is closed as soon as it connects, with a
 * 5 second limit. The first 20 are a warm-up and are not counted. It prints one
 * JSON line per target: samples, failures, p50_ms, p95_ms, max_ms and the
 * address family.
 *
 * Built-ins only (node:net, node:dns, node:perf_hooks), so it runs inside the
 * API image with nothing installed. It reads no environment variable and writes
 * no file. A connection string or any argument with a credential is refused.
 *
 * Exit code: 0 when every target answered at least once, 1 when a target had no
 * sample or its name did not resolve, 2 for a malformed argument.
 */

import dns from 'node:dns';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const DEFAULTS = Object.freeze({
  attempts: 300,
  warmup: 20,
  gapMs: 50,
  timeoutMs: 5000,
});

const USAGE = 'expected host:port, for example example.com:443 (host name or IP, port 1 to 65535)';
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/**
 * Nearest-rank percentile. Returns null for no values. Does not reorder the input.
 */
export function percentile(values, p) {
  if (!Number.isFinite(p) || p < 0 || p > 100) {
    throw new RangeError('percentile rank must be a number from 0 to 100');
  }
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/**
 * Parse `host:port` or `[ipv6]:port`. The error never repeats the argument, so a
 * pasted connection string cannot end up in a log.
 */
export function parseTarget(arg) {
  const fail = () => {
    throw new TypeError(USAGE);
  };
  if (typeof arg !== 'string' || arg.length === 0) return fail();

  let host;
  let portText;
  if (arg.startsWith('[')) {
    const end = arg.indexOf(']');
    if (end < 0 || arg[end + 1] !== ':') return fail();
    host = arg.slice(1, end);
    portText = arg.slice(end + 2);
    if (net.isIP(host) !== 6) return fail();
  } else {
    const parts = arg.split(':');
    if (parts.length !== 2) return fail();
    [host, portText] = parts;
    if (!HOST_RE.test(host)) return fail();
  }

  if (!/^[0-9]{1,5}$/.test(portText)) return fail();
  const port = Number(portText);
  if (port < 1 || port > 65535) return fail();
  return { host, port };
}

function round(value) {
  return value === null ? null : Math.round(value * 1000) / 1000;
}

export function summarize({ host, port, family, samples, failures }) {
  return {
    host,
    port,
    family,
    samples: samples.length,
    failures,
    p50_ms: round(percentile(samples, 50)),
    p95_ms: round(percentile(samples, 95)),
    max_ms: round(samples.length === 0 ? null : Math.max(...samples)),
  };
}

function connectOnce(address, port, timeoutMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.connect({ host: address, port });
    let settled = false;
    const done = (ms) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ms);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(performance.now() - started));
    socket.once('timeout', () => done(null));
    socket.once('error', () => done(null));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Probe one target. `options` exists so tests can run a short loop; the command
 * line always uses DEFAULTS.
 */
export async function probeHost({ host, port }, options = {}) {
  const { attempts, warmup, gapMs, timeoutMs } = { ...DEFAULTS, ...options };
  const { address, family } = await dns.promises.lookup(host);
  const familyName = family === 6 ? 'IPv6' : 'IPv4';

  const samples = [];
  let failures = 0;
  for (let i = 0; i < attempts; i += 1) {
    const ms = await connectOnce(address, port, timeoutMs);
    if (i >= warmup) {
      if (ms === null) failures += 1;
      else samples.push(ms);
    }
    if (i < attempts - 1) await sleep(gapMs);
  }
  return summarize({ host, port, family: familyName, samples, failures });
}

async function main(argv) {
  if (argv.length === 0) {
    console.error(`usage: neon-tcp-probe.mjs host:port [host:port ...]\n${USAGE}`);
    return 2;
  }
  let targets;
  try {
    targets = argv.map(parseTarget);
  } catch {
    console.error(`refused: ${USAGE}`);
    return 2;
  }

  let exitCode = 0;
  for (const target of targets) {
    try {
      const result = await probeHost(target);
      console.log(JSON.stringify(result));
      if (result.samples === 0) exitCode = 1;
    } catch (error) {
      console.log(
        JSON.stringify({ host: target.host, port: target.port, error: error.code ?? 'ERROR' }),
      );
      exitCode = 1;
    }
  }
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
