import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';

import { REWARD_REASON_MAX } from 'src/admin/rewards/reward-record';
import { requireTrimmedString } from 'src/common/mongo-query';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { RequestDistributeQuestRank } from './distribute-quest-rank.dto';

/**
 * #4368: the quest prize credit takes a reason. These run the body through
 * the global pipe exactly as a request meets it, so a credit without a reason
 * is refused in the pipe's own words before the handler runs and nothing is
 * credited. The reason is trimmed first, as Create Reward's is.
 */
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const metadata: ArgumentMetadata = {
  type: 'body',
  metatype: RequestDistributeQuestRank,
  data: '',
};

const prize = {
  quest_id: '507f1f77bcf86cd799439011',
  rank: 1,
  user: '507f1f77bcf86cd799439012',
  expected_amount: 1200,
  expected_currency: 'THB',
};

const MISSING = [
  'reason must be shorter than or equal to 500 characters',
  'reason should not be empty',
  'reason must be a string',
];

/** The pipe's words for a body it refuses. A body it lets through fails here. */
async function refusedWith(body: Record<string, unknown>): Promise<string[]> {
  const error: unknown = await pipe.transform(body, metadata).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  const response = (error as BadRequestException).getResponse() as {
    message: string[];
  };
  return response.message;
}

describe('RequestDistributeQuestRank > reason (#4368)', () => {
  it.each([
    ['no reason', {}],
    ['a null reason', { reason: null }],
  ])(
    'given %s > then the pipe refuses the credit in its own words',
    async (_label, extra) => {
      expect(await refusedWith({ ...prize, ...extra })).toEqual(MISSING);
    },
  );

  it('given only spaces > then it is trimmed and refused as empty', async () => {
    expect(await refusedWith({ ...prize, reason: '   ' })).toEqual([
      'reason should not be empty',
    ]);
  });

  it('given 501 characters after trimming > then it is refused', async () => {
    expect(
      await refusedWith({ ...prize, reason: ` ${'x'.repeat(501)} ` }),
    ).toEqual(['reason must be shorter than or equal to 500 characters']);
  });

  it('given a number > then it is refused as not text', async () => {
    expect(await refusedWith({ ...prize, reason: 5 })).toEqual([
      'reason must be shorter than or equal to 500 characters',
      'reason must be a string',
    ]);
  });

  it('given a padded reason > then the handler receives it trimmed', async () => {
    await expect(
      pipe.transform(
        { ...prize, reason: '  Paid by hand after the board fix  ' },
        metadata,
      ),
    ).resolves.toMatchObject({ reason: 'Paid by hand after the board fix' });
  });

  it('given 500 characters after trimming > then it is accepted', async () => {
    const reason = 'x'.repeat(REWARD_REASON_MAX);
    expect(REWARD_REASON_MAX).toBe(500);
    await expect(
      pipe.transform({ ...prize, reason: ` ${reason} ` }, metadata),
    ).resolves.toMatchObject({ reason });
  });

  // The pipe counts UTF-16 code units, as the service, the admin's text boxes
  // and its mock do: an emoji is 2. class-validator's @MaxLength counted an
  // emoji as 1 and skipped variation selectors, so it passed reasons the
  // service then refused.
  it.each([
    ['251 emoji, 502 UTF-16 code units', '\u{1F600}'.repeat(251)],
    [
      '400 letters and 101 variation selectors, 501 code units',
      `${'x'.repeat(400)}${'\uFE0F'.repeat(101)}`,
    ],
  ])(
    'given %s > then the pipe refuses it in its own words',
    async (_label, reason) => {
      expect(await refusedWith({ ...prize, reason })).toEqual([
        'reason must be shorter than or equal to 500 characters',
      ]);
    },
  );

  it('given 250 emoji, 500 UTF-16 code units > then it is accepted whole', async () => {
    const reason = '\u{1F600}'.repeat(250);
    await expect(
      pipe.transform({ ...prize, reason }, metadata),
    ).resolves.toMatchObject({ reason });
  });

  it('never passes a reason the service refuses, nor refuses one it takes', async () => {
    const samples = [
      'x'.repeat(500),
      'x'.repeat(501),
      '\u{1F600}'.repeat(250),
      '\u{1F600}'.repeat(251),
      `${'x'.repeat(499)}\u{1F600}`,
      `${'x'.repeat(400)}${'\uFE0F'.repeat(100)}`,
      `${'x'.repeat(400)}${'\uFE0F'.repeat(101)}`,
      'ก่'.repeat(250),
      `${'ก่'.repeat(250)}ก`,
      '   ',
    ];
    for (const reason of samples) {
      const piped = await pipe.transform({ ...prize, reason }, metadata).then(
        () => true,
        () => false,
      );
      let served = true;
      try {
        requireTrimmedString(reason, REWARD_REASON_MAX, 'reason');
      } catch {
        served = false;
      }
      expect([reason.length, piped]).toEqual([reason.length, served]);
    }
  });
});
