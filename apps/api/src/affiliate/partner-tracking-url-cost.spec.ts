import 'reflect-metadata';
import { BadRequestException, ValidationPipe, type Type } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { SaveLandingRailsDto } from 'src/admin/dto/update-admin.dto';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import {
  IsNotPartnerTrackingUrl,
  isPartnerTrackingUrl,
  partnerTrackingUrlRefusal,
} from './partner-tracking-url';

/*
 * #5143 F1 and M1 (the fresh reviews of #5135 and #5143): what reading one
 * value, and a whole request, may cost. `@ArrayMaxSize` does not stop the
 * nested checks, so a set as large as the 256 KB body limit gets every link
 * read.
 *
 * Two kinds of proof. The count tests are exact and do not depend on the
 * machine: they count how often the rule asks the partner predicates about a
 * host (each ask is the four host predicates, which rebuild about twenty
 * authority hosts: the cost that adds up). The timing tests are the end-to-end
 * claim, with limits several times the time measured on a laptop so a slow
 * runner passes.
 *
 * Not "well under a second": the costliest set the rule ACCEPTS, whose every
 * value holds exactly 16 tiny links, takes 0.7 to 0.85 s of CPU for 1,083 rails
 * on an Apple-silicon laptop (CPU time; wall time on a busy machine is noise).
 * That floor is the price of the host predicates per distinct host, which
 * tracking-link-authority.ts shares with the mint; this rule asks each host once
 * per value.
 */

const mockInvolveAsks = jest.fn();
const mockLinkReads = jest.fn();

// Pass-through: the real predicate runs, and every call to it is counted. It is
// the first of the four host predicates, asked once per host, so its count is
// the number of hosts asked about.
jest.mock('./tracking-link-authority', () => {
  const actual = jest.requireActual<typeof import('./tracking-link-authority')>(
    './tracking-link-authority',
  );
  return {
    ...actual,
    isTrustedInvolveTrackingLink: (
      ...args: Parameters<typeof actual.isTrustedInvolveTrackingLink>
    ) => {
      mockInvolveAsks();
      return actual.isTrustedInvolveTrackingLink(...args);
    },
  };
});

// Pass-through, as above: our Impact click path is asked about every web link
// the rule reads (the host answers are shared), so its count is the number of
// links read.
jest.mock('src/impact/impact-tracking-link', () => {
  const actual = jest.requireActual<
    typeof import('src/impact/impact-tracking-link')
  >('src/impact/impact-tracking-link');
  return {
    ...actual,
    isImpactAccountClickUrl: (
      ...args: Parameters<typeof actual.isImpactAccountClickUrl>
    ) => {
      mockLinkReads();
      return actual.isImpactAccountClickUrl(...args);
    },
  };
});

/** How many links the rule read while it read `value`. */
function linksReadOf(value: string): number {
  mockLinkReads.mockClear();
  isPartnerTrackingUrl(value);
  return mockLinkReads.mock.calls.length;
}

/** How many hosts the rule asked the partner predicates about while it read `value`. */
function linksAskedAbout(value: string): number {
  mockInvolveAsks.mockClear();
  isPartnerTrackingUrl(value);
  return mockInvolveAsks.mock.calls.length;
}

/** A merchant page whose query holds `count` distinct links to merchant pages, then `tail`. */
function pageWithLinks(count: number, tail = ''): string {
  const pairs = Array.from(
    { length: count },
    (_, index) => `k${index}=//shop${index}.example.org/p`,
  );
  return `https://shop.example.com/?${pairs.join('&')}${tail}`;
}

const COSTLIEST_HEAD = 'x-app://shop.example.com/?';
// %25252541 decodes in three rounds: four decodings, each a valid URL holding every pair.
const FOUR_DECODINGS = '&z=%25252541';
const shortLink = (index: number) => `a${index}=//b${index}.c`;

/**
 * The costliest value the rule can be given: an app scheme (three candidate
 * links per decoding), a trailing escape that gives four decodings, and short
 * links in the query. Before #5143 every query value was read once per
 * candidate link of every decoding: 12 times.
 */
function costliestValueWithLinks(count: number): string {
  const pairs = Array.from({ length: count }, (_, index) => shortLink(index));
  return `${COSTLIEST_HEAD}${pairs.join('&')}${FOUR_DECODINGS}`;
}

/** The costliest value of at most `length` characters: as many short links as fit. */
function costliestValue(length: number): string {
  let count = 0;
  while (costliestValueWithLinks(count + 1).length <= length) count += 1;
  return costliestValueWithLinks(count);
}

describe('what reading one value costs (#5143 F1)', () => {
  it('reads each distinct query text once, however many decodings the value has', () => {
    const oneDecoding = pageWithLinks(16);
    const fourDecodings = pageWithLinks(16, FOUR_DECODINGS);
    // The three extra decodings add their own two candidate links each, and never a second pass over the 16.
    expect(
      linksAskedAbout(fourDecodings) - linksAskedAbout(oneDecoding),
    ).toBeLessThanOrEqual(8);
  });

  it('reads each link once, however many decodings of the value carry it', () => {
    const oneDecoding = pageWithLinks(16);
    const fourDecodings = pageWithLinks(16, FOUR_DECODINGS);
    // The three extra decodings add their own two candidate links each, and never a second read of the 16.
    expect(
      linksReadOf(fourDecodings) - linksReadOf(oneDecoding),
    ).toBeLessThanOrEqual(8);
  });

  it('reads each link of the costliest value that is not refused once, not once per candidate and decoding', () => {
    // 16 links in an app-scheme value with four decodings: 4 x 2 candidate links of its own, and the 16.
    expect(linksAskedAbout(costliestValueWithLinks(16))).toBeLessThanOrEqual(
      32,
    );
  });

  it('asks about each host once, however many links carry it', () => {
    const links = Array.from(
      { length: 16 },
      (_, index) => `k${index}=//one.example.org/p${index}`,
    ).join('&');
    // The page's own host, the `https` that one reading of it makes a host, and the one host of the 16 links.
    expect(
      linksAskedAbout(`https://shop.example.com/?${links}`),
    ).toBeLessThanOrEqual(4);
  });

  it('asks about a host once for all the decodings of the link that carries it', () => {
    // Each link is a link in four decodings (%25252525 to %252525, %2525, %25, %): 16 hosts, not 16 x 4 x 2 asks.
    const value = `https://shop.example.com/?${Array.from(
      { length: 16 },
      (_, index) => `u${index}=https://h${index}.example.org/p%25252525`,
    ).join('&')}`;
    expect(isPartnerTrackingUrl(value)).toBe(false);
    expect(linksAskedAbout(value)).toBeLessThanOrEqual(16 + 4);
  });

  it.each([2048, 4096])(
    'refuses the costliest %d-character value before reading any link in its query',
    (length) => {
      const value = costliestValue(length);
      expect(value.length).toBeLessThanOrEqual(length);
      expect(value.length).toBeGreaterThan(length - 40);
      expect(isPartnerTrackingUrl(value)).toBe(true);
      // Only the value's own candidate links (3 per decoding, 4 decodings) may be asked about.
      expect(linksAskedAbout(value)).toBeLessThanOrEqual(12);
    },
  );

  /**
   * 676 `scheme:` keys (`aa:` through `zz:`). None counts toward the 16 links,
   * and each is a different host once `https://` is put in front. The host cap
   * refuses the value before a 33rd new host is asked about.
   */
  const TWO_LETTER_KEYS = Array.from({ length: 26 }, (_, i) =>
    Array.from(
      { length: 26 },
      (__, j) =>
        `${String.fromCharCode(97 + i)}${String.fromCharCode(97 + j)}:`,
    ).join('&'),
  ).join('&');

  it('refuses 676 uncounted scheme keys after at most 33 host checks', () => {
    const value = `https://shop.example.com/?${TWO_LETTER_KEYS}`;
    expect(value.split('&')).toHaveLength(676);
    expect(isPartnerTrackingUrl(value)).toBe(true);
    expect(partnerTrackingUrlRefusal(value)).toBe(
      'names more than 32 hosts, too many to check for a partner tracking link.',
    );
    expect(linksAskedAbout(value)).toBeLessThanOrEqual(33);
  });
});

class HostProbe {
  @IsNotPartnerTrackingUrl()
  link?: unknown;
}

describe('validate and defaultMessage share one reading (#6139)', () => {
  it('asks the host predicates once for a value both of them read', async () => {
    const value = 'https://invl.me/abc';
    const once = linksAskedAbout(value);
    const message = partnerTrackingUrlRefusal(value);
    expect(once).toBeGreaterThan(0);
    mockInvolveAsks.mockClear();
    const errors = await validate(plainToInstance(HostProbe, { link: value }));
    expect(errors.map((error) => error.constraints)).toEqual([
      { isNotPartnerTrackingUrl: `link ${message}` },
    ]);
    expect(mockInvolveAsks).toHaveBeenCalledTimes(once);
  });
});

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const BODY_LIMIT_BYTES = 256 * 1024;

/** The body of a landing-rails save: as many rails as fit under the body limit, rail `n` with the link `linkOf(n)`. */
function railsBodyOf(linkOf: (rail: number) => string): { rails: unknown[] } {
  const rail = (index: number) => ({
    railId: `rail-${String(index).padStart(4, '0')}`,
    link: linkOf(index),
  });
  const count = Math.floor(
    (BODY_LIMIT_BYTES - 16) / (JSON.stringify(rail(0)).length + 1),
  );
  let rails = Array.from({ length: count }, (_, index) => rail(index));
  // A link that grows with the rail number can push the body over the limit: drop rails until it fits.
  while (JSON.stringify({ rails }).length > BODY_LIMIT_BYTES) {
    rails = rails.slice(0, -1);
  }
  return { rails };
}

/**
 * One pass of the body through the global pipe: the messages of the 400 it ends
 * in (none when it is saved), the wall time, and the CPU time of the worker
 * (user plus system, in milliseconds), which a busy machine does not stretch.
 */
async function throughThePipe(
  body: unknown,
): Promise<{ messages: string[]; wallMs: number; cpuMs: number }> {
  const cpuBefore = process.cpuUsage();
  const started = performance.now();
  let messages: string[] = [];
  try {
    await pipe.transform(body, {
      type: 'body',
      metatype: SaveLandingRailsDto as Type<unknown>,
      data: '',
    });
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    const { message } = error.getResponse() as { message?: unknown };
    messages = Array.isArray(message) ? message.map(String) : [String(message)];
  }
  const wallMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuBefore);
  return { messages, wallMs, cpuMs: (cpu.user + cpu.system) / 1000 };
}

describe('a landing-rails set as large as the 256 KB body limit (#5143 F1)', () => {
  const LIMIT_MS = 1000;
  const ATTEMPTS = 3;

  /**
   * The fastest of up to three runs. A run under the limit ends the loop: a
   * busy runner only ever adds time, so one fast run shows the work is small.
   */
  async function fastestRun(body: unknown): Promise<number> {
    let fastest = Number.POSITIVE_INFINITY;
    for (
      let attempt = 0;
      attempt < ATTEMPTS && fastest >= LIMIT_MS;
      attempt += 1
    ) {
      fastest = Math.min(fastest, (await throughThePipe(body)).wallMs);
    }
    return fastest;
  }

  it.each([
    ['a 2048-character link in every rail', costliestValue(2048)],
    [
      'a 4096-character link in every rail, the longest the rule reads',
      costliestValue(4096),
    ],
  ])(
    'is answered in under a second, saved or refused: %s',
    async (_label, link) => {
      const body = railsBodyOf(() => link);
      const bytes = JSON.stringify(body).length;
      expect(bytes).toBeLessThanOrEqual(BODY_LIMIT_BYTES);
      expect(bytes).toBeGreaterThan(BODY_LIMIT_BYTES * 0.9);
      expect(await fastestRun(body)).toBeLessThan(LIMIT_MS);
    },
    120_000,
  );
});

/*
 * The costliest set the rule ACCEPTS: every value holds exactly 16 links, so
 * none is refused unread and each is read in full. The limit is CPU time with
 * room for a runner several times slower than a laptop; the count tests above
 * are the exact guard, and this one catches a cost that grows without them.
 */
describe('the costliest set the rule accepts (#5143 M1)', () => {
  const CPU_LIMIT_MS = 5000;
  const ATTEMPTS = 3;

  /** The fastest of up to three runs in CPU time, ending as soon as one is under the limit. */
  async function fastestCpuRun(
    body: unknown,
  ): Promise<{ cpuMs: number; messages: string[] }> {
    let best = { cpuMs: Number.POSITIVE_INFINITY, messages: [] as string[] };
    for (
      let attempt = 0;
      attempt < ATTEMPTS && best.cpuMs >= CPU_LIMIT_MS;
      attempt += 1
    ) {
      const run = await throughThePipe(body);
      if (run.cpuMs < best.cpuMs) best = run;
    }
    return best;
  }

  // [label, the link of rail n, fewest rails that fit under the body limit]
  it.each([
    [
      'the same 16 links in every rail (the shape sized in the review)',
      () => costliestValueWithLinks(16),
      1000,
    ],
    [
      'a different host in every link',
      (rail: number) =>
        `${COSTLIEST_HEAD}${Array.from({ length: 16 }, (_, index) => `a${index}=//b${rail * 16 + index}.c`).join('&')}${FOUR_DECODINGS}`,
      900,
    ],
    [
      'sixteen links in four decodings each (the costliest before the host memo)',
      (rail: number) =>
        `https://shop.example.com/?${Array.from({ length: 16 }, (_, index) => `u${index}=https://h${rail * 16 + index}.example.org/p%25252525`).join('&')}`,
      300,
    ],
  ])(
    'accepts every link, in under 5 s of CPU: %s',
    async (_label, linkOf, fewestRails) => {
      const body = railsBodyOf(linkOf);
      const bytes = JSON.stringify(body).length;
      expect(bytes).toBeLessThanOrEqual(BODY_LIMIT_BYTES);
      expect(bytes).toBeGreaterThan(BODY_LIMIT_BYTES * 0.9);
      expect(body.rails.length).toBeGreaterThan(fewestRails);
      const { cpuMs, messages } = await fastestCpuRun(body);
      // The only 400 is the set's own size limit: no rail's link is named.
      expect(
        messages.filter((message) => /^rails\.\d+\.link /.test(message)),
      ).toEqual([]);
      expect(
        messages.some((message) =>
          message.startsWith('rails must contain no more than'),
        ),
      ).toBe(true);
      expect(cpuMs).toBeLessThan(CPU_LIMIT_MS);
    },
    120_000,
  );
});
