import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { SwitchBrandDto } from './switch-brand.dto';

/**
 * #3981: `PATCH /brand/:id/switch` body, through the same global pipe as
 * main.ts. A reason is required to switch a brand off; it is trimmed first,
 * so a reason of only spaces is no reason.
 */
describe('SwitchBrandDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: SwitchBrandDto,
    data: '',
  };
  const run = (body: unknown) =>
    pipe.transform(body, metadata) as Promise<SwitchBrandDto>;
  const messagesOf = async (body: unknown): Promise<string[]> => {
    const error = await run(body).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    const response = (error as BadRequestException).getResponse() as {
      message: string[];
    };
    return response.message;
  };

  it('switching off > keeps the reason, trimmed', async () => {
    await expect(
      run({ on: false, reason: '  Partner contract paused  ' }),
    ).resolves.toEqual({ on: false, reason: 'Partner contract paused' });
  });

  it('switching on > needs no reason', async () => {
    await expect(run({ on: true })).resolves.toEqual({ on: true });
  });

  it('switching on > keeps a reason when one is given', async () => {
    await expect(run({ on: true, reason: ' Renewed ' })).resolves.toEqual({
      on: true,
      reason: 'Renewed',
    });
  });

  it.each([
    ['missing', { on: false }],
    ['empty', { on: false, reason: '' }],
    ['only spaces', { on: false, reason: '   ' }],
  ])('switching off with the reason %s > 400', async (_label, body) => {
    await expect(messagesOf(body)).resolves.toContain(
      'Say why the brand is switched off.',
    );
  });

  it('a reason over 500 characters > 400', async () => {
    await expect(
      messagesOf({ on: false, reason: 'x'.repeat(501) }),
    ).resolves.toContain(
      'reason must be shorter than or equal to 500 characters',
    );
  });

  it('a reason of exactly 500 characters > accepted', async () => {
    await expect(
      run({ on: false, reason: 'x'.repeat(500) }),
    ).resolves.toMatchObject({ on: false });
  });

  it.each([
    ['missing', {}],
    ['a string', { on: 'false', reason: 'Paused' }],
    ['a number', { on: 0, reason: 'Paused' }],
  ])('`on` %s > 400', async (_label, body) => {
    await expect(messagesOf(body)).resolves.toContain(
      'on must be a boolean value',
    );
  });

  it('a reason that is not text > 400', async () => {
    await expect(messagesOf({ on: false, reason: 42 })).resolves.toContain(
      'reason must be a string',
    );
  });

  it('an unknown key > 400, as every admin write', async () => {
    await expect(
      messagesOf({ on: false, reason: 'Paused', force: true }),
    ).resolves.toContain('property force should not exist');
  });
});
