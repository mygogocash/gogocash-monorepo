/**
 * Record a REAL `/shopeextra/all` Thailand response as a test fixture.
 *
 * Why this exists (#712 — #586 REQ-DEP-3 / REQ-TEST-4)
 * ----------------------------------------------------
 * The only committed `/shopeextra/all` fixture
 * (`src/involve-xtra/__fixtures__/shopeextra-th.sample.json`) is hand-authored
 * and self-declares as SYNTHETIC. The Involve Xtra Shops v1 Definition of Done
 * is "real API or it didn't happen": one real recorded Shopee-TH response must
 * replace it before v1 counts as done. CI must still never call Involve live
 * (REQ-TEST-4), so the recording is a deliberate, manual, credentialed step —
 * this script — and the committed JSON is what tests consume.
 *
 * Requirements to RUN it (owner-gated; the script itself needs no secrets to
 * exist in the repo):
 *   - `INVOLVE_SECRET` — the Involve Publisher API secret (REQ-DEP-1). Read from
 *     the environment or `apps/api/.env`; never passed on the command line.
 *   - Shopee **Thailand** advertiser approval on the same publisher account
 *     (REQ-DEP-2) — without it the endpoint authenticates fine but returns zero
 *     rows, and the script exits non-zero rather than commit an empty fixture.
 *
 * Usage (from `apps/api`):
 *   npm run involve:record-fixture              # write the recorded fixture
 *   npm run involve:record-fixture -- --stdout  # print, write nothing
 *   npm run involve:record-fixture -- --help
 *
 * What it does
 *   1. Authenticates exactly like `InvolveService.signIn()`
 *      (POST /authenticate `{ secret, key: 'general' }`).
 *   2. Pages POST /shopeextra/all with the SAME body the production sync sends
 *      (`filters.country=Thailand`, `filters.sort_type=default`), so the
 *      recording is representative of what `syncShopeeXtra()` really receives.
 *   3. Replays every recorded row through the production `mapShopeeXtraRow()`
 *      and reports mapped/rejected counts — this is the actual DoD question
 *      ("does our mapper survive real Shopee-TH rows?"), answered at record
 *      time instead of at deploy time.
 *   4. Refuses to write if the payload contains the API secret or the bearer
 *      token (a recorded fixture is committed to git — it must never carry a
 *      credential).
 *
 * Promoting the recording into the unit fixture
 *   The default output is a NEW file, `shopeextra-th.recorded.json`; the
 *   synthetic sample is left alone because it deliberately carries a malformed
 *   row that exercises the reject path and a real feed probably will not. To
 *   satisfy REQ-DEP-3, copy the recording over
 *   `src/involve-xtra/__fixtures__/shopeextra-th.sample.json` and update the
 *   row-count expectations in `commissions-xtra-sync.service.spec.ts` — this
 *   script prints exactly those numbers ("fetched / mapped / rejected" and the
 *   mapped shopId list) so the swap is mechanical.
 *
 * Secret-safety note: `InvolveService.signIn()` carries an incident comment
 * (staging 2026-07-10) about a raw axios error rethrowing the request body —
 * which embeds `INVOLVE_SECRET`. This script never rethrows an upstream error
 * object; it reports only the HTTP status.
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import axios from 'axios';

import {
  mapShopeeXtraRow,
  type ShopeeXtraRow,
} from '../src/involve-xtra/involve-xtra.mappers';

const INVOLVE_ENDPOINT = 'https://api.involve.asia/api';
const SHOPEEXTRA_PATH = '/shopeextra/all';
const TIMEOUT_MS = 20_000;

const DEFAULT_OUT = resolve(
  __dirname,
  '../src/involve-xtra/__fixtures__/shopeextra-th.recorded.json',
);

export interface RecordFixtureOptions {
  country: string;
  limit: number;
  maxPages: number;
  out: string;
  stdout: boolean;
  help: boolean;
}

export const RECORD_FIXTURE_USAGE = [
  'Usage: npm run involve:record-fixture -- [options]',
  '',
  '  --country <name>   Involve country filter (default: Thailand)',
  '  --limit <n>        rows per page, 1-200 (default: 200)',
  '  --max-pages <n>    pages to record, 1-100 (default: 1)',
  '  --out <path>       output file (default: __fixtures__/shopeextra-th.recorded.json)',
  '  --stdout           print the fixture instead of writing it',
  '  --help             show this message',
  '',
  'Requires INVOLVE_SECRET in the environment or apps/api/.env.',
].join('\n');

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function parseRecordFixtureOptions(argv: string[]): RecordFixtureOptions {
  const options: RecordFixtureOptions = {
    country: 'Thailand',
    limit: 200,
    maxPages: 1,
    out: DEFAULT_OUT,
    stdout: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }

    if (arg === '--stdout') {
      options.stdout = true;
      continue;
    }

    if (arg === '--country') {
      const value = argv[index + 1]?.trim();
      if (value) options.country = value;
      index += 1;
      continue;
    }

    if (arg === '--limit') {
      options.limit = clampInt(argv[index + 1], options.limit, 1, 200);
      index += 1;
      continue;
    }

    if (arg === '--max-pages') {
      options.maxPages = clampInt(argv[index + 1], options.maxPages, 1, 100);
      index += 1;
      continue;
    }

    if (arg === '--out') {
      const value = argv[index + 1]?.trim();
      if (value) options.out = resolve(process.cwd(), value);
      index += 1;
    }
  }

  return options;
}

export interface RowSummary {
  fetched: number;
  mapped: number;
  rejected: number;
  mappedShopIds: number[];
}

/**
 * Replay recorded rows through the production mapper. `mapShopeeXtraRow()`
 * returns null for a row the sync would skip, so `rejected` is exactly the
 * `skipped` count `syncShopeeXtra()` would report for this payload.
 */
export function summarizeRows(rows: ShopeeXtraRow[]): RowSummary {
  const mappedShopIds: number[] = [];
  let rejected = 0;
  for (const row of rows) {
    const mapped = mapShopeeXtraRow(row);
    if (mapped) {
      mappedShopIds.push(mapped.shopId);
    } else {
      rejected += 1;
    }
  }
  return {
    fetched: rows.length,
    mapped: mappedShopIds.length,
    rejected,
    mappedShopIds,
  };
}

/**
 * Fail closed if a credential made it into the payload. A recorded fixture is
 * committed to the repository, so this is the last gate before it becomes a
 * permanent part of git history.
 */
export function assertNoSecretLeak(
  serialized: string,
  secrets: (string | undefined)[],
): void {
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    // Ignore trivially short values — they would false-positive on ordinary
    // substrings of a legitimate response.
    if (!trimmed || trimmed.length < 8) continue;
    if (serialized.includes(trimmed)) {
      throw new Error(
        'Recorded payload contains a credential (API secret or bearer token); refusing to write the fixture.',
      );
    }
  }
}

export interface ShopeeXtraEnvelope {
  status?: string;
  message?: string;
  data?: {
    page?: number;
    limit?: number;
    count?: number;
    nextPage?: number | null;
    data?: ShopeeXtraRow[];
  };
}

export interface RecordedFixture extends ShopeeXtraEnvelope {
  _note: string;
}

/**
 * Assemble the committed fixture: the upstream envelope shape the sync service
 * consumes, with every recorded page flattened into a single terminal page
 * (`nextPage: null`) plus a provenance note. Keeping the envelope shape means
 * the existing spec can mock `axios.post` with this file unchanged.
 */
export function buildRecordedFixture(input: {
  country: string;
  limit: number;
  pages: number;
  rows: ShopeeXtraRow[];
  summary: RowSummary;
  recordedAt: string;
}): RecordedFixture {
  const { country, limit, pages, rows, summary, recordedAt } = input;
  return {
    _note: [
      `REAL recorded ${SHOPEEXTRA_PATH} response (country=${country}).`,
      `Recorded ${recordedAt} by apps/api/scripts/record-involve-xtra-fixture.ts (#712, #586 REQ-DEP-3).`,
      `${pages} page(s) x limit ${limit}; ${summary.fetched} rows,`,
      `${summary.mapped} mapped and ${summary.rejected} rejected by mapShopeeXtraRow().`,
      'Do not hand-edit: re-record with `npm run involve:record-fixture`.',
    ].join(' '),
    status: 'success',
    message: 'ok',
    data: {
      page: 1,
      limit,
      count: rows.length,
      nextPage: null,
      data: rows,
    },
  };
}

/** Upstream status code for a failed call, without touching the error body. */
function upstreamStatus(error: unknown): number | string {
  const status = (error as { response?: { status?: number } })?.response
    ?.status;
  return status ?? 'no response';
}

async function authenticate(secret: string): Promise<string> {
  let token: unknown;
  try {
    const res = await axios.post<{ data?: { token?: string } }>(
      `${INVOLVE_ENDPOINT}/authenticate`,
      { secret, key: 'general' },
      { timeout: TIMEOUT_MS },
    );
    token = res.data?.data?.token;
  } catch (error) {
    // Never surface the error object: it embeds the request body (the secret).
    throw new Error(
      `Involve /authenticate failed (HTTP ${upstreamStatus(error)}). Check INVOLVE_SECRET.`,
    );
  }
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Involve /authenticate returned no token.');
  }
  return token;
}

async function fetchPage(
  token: string,
  body: Record<string, unknown>,
): Promise<ShopeeXtraEnvelope> {
  try {
    const res = await axios.post<ShopeeXtraEnvelope>(
      `${INVOLVE_ENDPOINT}${SHOPEEXTRA_PATH}`,
      body,
      {
        headers: { Authorization: `Bearer ${token}` },
        timeout: TIMEOUT_MS,
      },
    );
    return res.data;
  } catch (error) {
    throw new Error(
      `Involve ${SHOPEEXTRA_PATH} failed (HTTP ${upstreamStatus(error)}).`,
    );
  }
}

export async function recordInvolveXtraFixture(
  options: RecordFixtureOptions,
): Promise<void> {
  const secret = process.env.INVOLVE_SECRET?.trim();
  if (!secret) {
    throw new Error(
      'INVOLVE_SECRET is required (REQ-DEP-1). Set it in the environment or apps/api/.env.',
    );
  }

  const token = await authenticate(secret);

  const rows: ShopeeXtraRow[] = [];
  let page = 1;
  let pages = 0;
  while (pages < options.maxPages) {
    const envelope = await fetchPage(token, {
      filters: { country: options.country, sort_type: 'default' },
      limit: options.limit,
      page,
    });
    pages += 1;
    const batch = envelope?.data?.data ?? [];
    rows.push(...batch);
    const nextPage = envelope?.data?.nextPage;
    if (!nextPage || batch.length === 0) break;
    page = nextPage;
  }

  if (rows.length === 0) {
    throw new Error(
      `${SHOPEEXTRA_PATH} returned 0 rows for country=${options.country}. ` +
        'This is the expected result until Shopee-TH advertiser approval lands (REQ-DEP-2); ' +
        'an empty fixture would be worse than the synthetic one, so nothing was written.',
    );
  }

  const summary = summarizeRows(rows);
  const fixture = buildRecordedFixture({
    country: options.country,
    limit: options.limit,
    pages,
    rows,
    summary,
    recordedAt: new Date().toISOString(),
  });

  const serialized = `${JSON.stringify(fixture, null, 2)}\n`;
  assertNoSecretLeak(serialized, [secret, token]);

  console.log(
    `[record-involve-xtra-fixture] pages=${pages} fetched=${summary.fetched} ` +
      `mapped=${summary.mapped} rejected=${summary.rejected}`,
  );
  console.log(
    `[record-involve-xtra-fixture] mapped shopIds: ${JSON.stringify(summary.mappedShopIds)}`,
  );
  if (summary.rejected > 0) {
    console.warn(
      `[record-involve-xtra-fixture] ${summary.rejected} real row(s) were rejected by mapShopeeXtraRow(). ` +
        'Inspect them before promoting: a real feed rejecting rows means the mapper or the pinned ' +
        'schema (spec §6) disagrees with production data.',
    );
  }

  if (options.stdout) {
    process.stdout.write(serialized);
    return;
  }

  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, serialized, 'utf8');
  console.log(`[record-involve-xtra-fixture] wrote ${options.out}`);
  console.log(
    '[record-involve-xtra-fixture] to satisfy REQ-DEP-3, copy it over ' +
      '__fixtures__/shopeextra-th.sample.json and update the counts in ' +
      'commissions-xtra-sync.service.spec.ts using the numbers above.',
  );
}

async function main(): Promise<void> {
  const options = parseRecordFixtureOptions(process.argv.slice(2));
  if (options.help) {
    console.log(RECORD_FIXTURE_USAGE);
    return;
  }
  await recordInvolveXtraFixture(options);
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(
      `[record-involve-xtra-fixture] failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
