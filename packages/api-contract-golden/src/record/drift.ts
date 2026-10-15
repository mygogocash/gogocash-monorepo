// The drift locator for bin/record.ts --check: the lines that say how a fresh
// recording differs from the committed fixture. Pure, with no I/O. As in
// diffResponse, "now" is the fresh recording and "recorded" the committed one.
import type { GoldenExchange, GoldenFixture, GoldenRequest } from "../fixture.ts";
import { diffResponse } from "../replay.ts";

const SAME = "the content is the same; only the fixture's formatting differs (re-record it)";

/**
 * Whether two requests are the same request, as the suite states it: method,
 * path, auth, body and header names. A header's value is not part of that, since a
 * suite may take an earlier response's ETag (`{{etag:N}}`).
 */
function sameRequestShape(fresh: GoldenRequest, committed: GoldenRequest): boolean {
  return (
    fresh.method === committed.method &&
    fresh.path === committed.path &&
    JSON.stringify(fresh.auth ?? null) === JSON.stringify(committed.auth ?? null) &&
    JSON.stringify(fresh.body ?? null) === JSON.stringify(committed.body ?? null) &&
    JSON.stringify(Object.keys(fresh.headers).sort()) === JSON.stringify(Object.keys(committed.headers).sort())
  );
}

/**
 * Every difference between the committed fixture and a fresh recording of the
 * same suite, as readable lines, most structural first. At most `limit` lines
 * are kept; the rest are counted in one final line.
 */
export function locateDrift(committed: GoldenFixture, fresh: GoldenFixture, limit = 20): string[] {
  const lines: string[] = [];
  if (fresh.op !== committed.op) lines.push(`op "${fresh.op}", recorded "${committed.op}"`);
  if (JSON.stringify(fresh.env) !== JSON.stringify(committed.env)) {
    lines.push(`env ${JSON.stringify(fresh.env)}, recorded ${JSON.stringify(committed.env)}`);
  }
  if (fresh.scenarios.length !== committed.scenarios.length) {
    lines.push(`${fresh.scenarios.length} scenarios now, ${committed.scenarios.length} recorded`);
  }
  const scenarios = Math.min(fresh.scenarios.length, committed.scenarios.length);
  for (let index = 0; index < scenarios; index++) {
    const freshScenario = fresh.scenarios[index]!;
    const committedScenario = committed.scenarios[index]!;
    if (freshScenario.name !== committedScenario.name) {
      lines.push(`scenario ${index}: "${freshScenario.name}", recorded "${committedScenario.name}"`);
      continue;
    }
    const label = `scenario "${freshScenario.name}"`;
    if (freshScenario.now !== committedScenario.now) lines.push(`${label}: now ${freshScenario.now}, recorded ${committedScenario.now}`);
    if (JSON.stringify(freshScenario.collections) !== JSON.stringify(committedScenario.collections)) {
      lines.push(`${label}: the documents differ from the recorded ones (the suite changed; re-record it)`);
    }
    if (freshScenario.exchanges.length !== committedScenario.exchanges.length) {
      lines.push(`${label}: ${freshScenario.exchanges.length} exchanges now, ${committedScenario.exchanges.length} recorded`);
    }
    const exchanges = Math.min(freshScenario.exchanges.length, committedScenario.exchanges.length);
    for (let at = 0; at < exchanges; at++) {
      const freshExchange: GoldenExchange = freshScenario.exchanges[at]!;
      const committedExchange: GoldenExchange = committedScenario.exchanges[at]!;
      const prefix = `${label} exchange ${at} ${freshExchange.request.method} ${freshExchange.request.path}: `;
      if (!sameRequestShape(freshExchange.request, committedExchange.request)) {
        lines.push(`${prefix}the request differs (the suite changed; re-record it)`);
        continue;
      }
      for (const name of Object.keys(committedExchange.request.headers).sort()) {
        const freshValue = freshExchange.request.headers[name];
        const committedValue = committedExchange.request.headers[name];
        if (freshValue !== committedValue) {
          lines.push(
            `${prefix}request header ${name}: now ${JSON.stringify(freshValue)}, recorded ${JSON.stringify(committedValue)} (an earlier response's ETag changed, or the suite did)`,
          );
        }
      }
      for (const line of diffResponse(committedExchange.response, freshExchange.response)) lines.push(prefix + line);
    }
  }
  if (lines.length === 0) return [SAME];
  if (lines.length <= limit) return lines;
  return [...lines.slice(0, limit), `… and ${lines.length - limit} more differences`];
}
