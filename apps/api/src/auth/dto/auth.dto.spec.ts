import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import {
  MobileAuthCallbackDto,
  MobileAuthHandoffDto,
  RegistrationTermsEvidenceDto,
  RequestOtpDto,
  SignInFirebaseDto,
  TelegramAuthDto,
} from './auth.dto';

describe('registration Terms evidence DTOs', () => {
  it.each([SignInFirebaseDto, TelegramAuthDto] as Array<
    new () => RegistrationTermsEvidenceDto
  >)('preserves exact version/hash evidence on %p', async (Dto) => {
    const dto = plainToInstance(Dto, {
      terms_version: '2.2',
      terms_content_sha256: 'a'.repeat(64),
    });
    const properties = (await validate(dto)).map((error) => error.property);
    expect(properties).not.toContain('terms_version');
    expect(properties).not.toContain('terms_content_sha256');
  });

  it('rejects malformed registration Terms evidence', async () => {
    const dto = plainToInstance(SignInFirebaseDto, {
      terms_version: 'latest',
      terms_content_sha256: 'not-a-hash',
    });
    expect((await validate(dto)).map((error) => error.property)).toEqual(
      expect.arrayContaining(['terms_version', 'terms_content_sha256']),
    );
  });
});

/**
 * Native PKCE handoff DTOs sit behind a controller kill-switch today, but the
 * global ValidationPipe still runs on the body. Undecorated / mis-shaped
 * fields must fail closed the same way LoginAdminDto.rememberMe is pinned —
 * whitelist stripping or a loose regex would silently weaken the re-enable
 * path.
 */
describe('MobileAuthHandoffDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: MobileAuthHandoffDto,
    data: '',
  };

  const valid = {
    state: 'a'.repeat(32),
    code_challenge: `${'A'.repeat(42)}_`,
  };

  it('accepts a well-formed state + code_challenge pair', async () => {
    const dto = plainToInstance(MobileAuthHandoffDto, valid);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves decorated fields through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      { ...valid },
      metadata,
    )) as MobileAuthHandoffDto;

    expect(transformed.state).toBe(valid.state);
    expect(transformed.code_challenge).toBe(valid.code_challenge);
  });

  it.each([
    ['state too short', { state: 'abc' }],
    ['state non-hex', { state: 'g'.repeat(32) }],
    ['challenge too short', { code_challenge: 'short' }],
    ['challenge illegal charset', { code_challenge: `${'A'.repeat(42)}+` }],
  ])('rejects %s', async (_name, override) => {
    const dto = plainToInstance(MobileAuthHandoffDto, {
      ...valid,
      ...override,
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects an unknown property under forbidNonWhitelisted', async () => {
    await expect(
      pipe.transform({ ...valid, code_verifier: 'a'.repeat(64) }, metadata),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('MobileAuthCallbackDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: MobileAuthCallbackDto,
    data: '',
  };

  const valid = {
    code: 'b'.repeat(64),
    state: 'c'.repeat(32),
    code_verifier: 'd'.repeat(64),
  };

  it('accepts a well-formed code + state + code_verifier triple', async () => {
    const dto = plainToInstance(MobileAuthCallbackDto, valid);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('preserves decorated fields through the global whitelist pipe', async () => {
    const transformed = (await pipe.transform(
      { ...valid },
      metadata,
    )) as MobileAuthCallbackDto;

    expect(transformed.code).toBe(valid.code);
    expect(transformed.state).toBe(valid.state);
    expect(transformed.code_verifier).toBe(valid.code_verifier);
  });

  it.each([
    ['code too short', { code: 'abcd' }],
    ['code non-hex', { code: 'g'.repeat(64) }],
    ['state too short', { state: 'abcd' }],
    ['verifier too short', { code_verifier: 'abcd' }],
    ['verifier non-hex', { code_verifier: 'g'.repeat(64) }],
  ])('rejects %s', async (_name, override) => {
    const dto = plainToInstance(MobileAuthCallbackDto, {
      ...valid,
      ...override,
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects an unknown property under forbidNonWhitelisted', async () => {
    await expect(
      pipe.transform({ ...valid, refresh_token: 'nope' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
  });
});

/**
 * #3664: the app's emailLink maps a request-otp 400 whose message contains
 * "valid email address" to EMAIL_INVALID (a@b.c, which its shape check lets
 * through). This pins the server text that mapping depends on.
 */
describe('RequestOtpDto (#3664)', () => {
  it('refuses a@b.c with the valid-email-address message', async () => {
    const dto = plainToInstance(RequestOtpDto, { email: 'a@b.c' });
    const emailMessages = (await validate(dto))
      .filter((error) => error.property === 'email')
      .flatMap((error) => Object.values(error.constraints ?? {}));
    expect(emailMessages).toEqual(
      expect.arrayContaining([expect.stringContaining('valid email address')]),
    );
  });
});
