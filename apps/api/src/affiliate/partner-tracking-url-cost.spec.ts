import 'reflect-metadata';
import { BadRequestException, ValidationPipe, type Type } from '@nestjs/common';

import { SaveLandingRailsDto } from 'src/admin/dto/update-admin.dto';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { isPartnerTrackingUrl } from './partner-tracking-url';

/*
 * #5143 F1 (the fresh review of #5135): what reading one value, and a whole
 * request, may cost. `@ArrayMaxSize` does not stop the nested checks, so a set
 * as large as the 256 KB body limit gets every link read.
 *
 * Two kinds of proof. The count tests are exact and do not depend on the
 * machine: they count how often the rule asks the partner predicates about a
 * link (each ask is a URL parse and about twenty authority checks, the cost
 * that adds up). The timing test is the end-to-end claim, with a limit about ten
 * times the time measured on a laptop so a slow runner passes.
 *
 * Not claimed: a set whose every value holds exactly 16 tiny links is read in
 * full, at about 4 ms of CPU per KB (about a second for 256 KB on a laptop).
 * That floor is the price of the five partner predicates per link, which
 * tracking-link-authority.ts shares with the mint.
 */

const mockInvolveAsks = jest.fn();

// Pass-through: the real predicate runs, and every call to it is counted. It is
// the first predicate the rule asks about each web link, so its count is the
// number of links read.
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

/** How many links the rule asked the partner predicates about while it read `value`. */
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

  it('reads each link of the costliest value that is not refused once, not once per candidate and decoding', () => {
    // 16 links in an app-scheme value with four decodings: 4 x 2 candidate links of its own, and the 16.
    expect(linksAskedAbout(costliestValueWithLinks(16))).toBeLessThanOrEqual(
      32,
    );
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
});

describe('a landing-rails set as large as the 256 KB body limit (#5143 F1)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const BODY_LIMIT_BYTES = 256 * 1024;
  const LIMIT_MS = 1000;
  const ATTEMPTS = 3;

  /** The body of a landing-rails save: as many rails as fit under the body limit, each with `link`. */
  function railsBodyOf(link: string): { rails: unknown[] } {
    const perRail = JSON.stringify({ railId: 'rail-0000', link }).length + 1;
    const count = Math.floor((BODY_LIMIT_BYTES - 16) / perRail);
    return {
      rails: Array.from({ length: count }, (_, index) => ({
        railId: `rail-${String(index).padStart(4, '0')}`,
        link,
      })),
    };
  }

  /** One pass of the body through the global pipe, in milliseconds. Saved or refused, both are an answer. */
  async function oneRun(body: unknown): Promise<number> {
    const started = performance.now();
    try {
      await pipe.transform(body, {
        type: 'body',
        metatype: SaveLandingRailsDto as Type<unknown>,
        data: '',
      });
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
    }
    return performance.now() - started;
  }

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
      fastest = Math.min(fastest, await oneRun(body));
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
      const body = railsBodyOf(link);
      const bytes = JSON.stringify(body).length;
      expect(bytes).toBeLessThanOrEqual(BODY_LIMIT_BYTES);
      expect(bytes).toBeGreaterThan(BODY_LIMIT_BYTES * 0.9);
      expect(await fastestRun(body)).toBeLessThan(LIMIT_MS);
    },
    120_000,
  );
});
