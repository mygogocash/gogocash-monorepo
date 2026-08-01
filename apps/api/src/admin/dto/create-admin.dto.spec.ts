import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { LoginAdminDto } from './create-admin.dto';

/**
 * "Keep me logged in" is only worth anything if `rememberMe` survives the
 * global pipe and reaches UserAdminService.login, which signs a 30-day token
 * instead of the 7-day default. The pipe runs `whitelist: true`, which strips
 * every UNDECORATED property — so the class-validator decorators on
 * `rememberMe` are load-bearing, not documentation. Drop them and the flag is
 * silently removed from the body and every admin quietly falls back to 7 days
 * with no other test failing.
 */
describe('LoginAdminDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: LoginAdminDto,
    data: '',
  };

  it('accepts a login without rememberMe', async () => {
    const dto = plainToInstance(LoginAdminDto, {
      email: 'admin@gogocash.co',
      password: 'secret',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it.each([true, false])(
    'accepts rememberMe=%s as a boolean',
    async (rememberMe) => {
      const dto = plainToInstance(LoginAdminDto, {
        email: 'admin@gogocash.co',
        password: 'secret',
        rememberMe,
      });

      await expect(validate(dto)).resolves.toHaveLength(0);
    },
  );

  it.each([true, false])(
    'preserves rememberMe=%s through the global whitelist pipe',
    async (rememberMe) => {
      // The regression guard that matters: `whitelist: true` drops undecorated
      // properties, so this asserts the flag actually arrives at the service.
      const transformed = (await pipe.transform(
        { email: 'admin@gogocash.co', password: 'secret', rememberMe },
        metadata,
      )) as LoginAdminDto;

      expect(transformed.rememberMe).toBe(rememberMe);
    },
  );

  it('rejects a non-boolean rememberMe rather than coercing it', async () => {
    // No `enableImplicitConversion`, so a stringly-typed "true" is a 400 rather
    // than a silent truthy coercion. The NextAuth authorize() callback is what
    // narrows the wire string to a boolean before calling the API.
    const dto = plainToInstance(LoginAdminDto, {
      email: 'admin@gogocash.co',
      password: 'secret',
      rememberMe: 'true',
    });

    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'rememberMe',
          constraints: expect.objectContaining({
            isBoolean: expect.any(String),
          }),
        }),
      ]),
    );
  });

  it('rejects an unknown property under forbidNonWhitelisted', async () => {
    await expect(
      pipe.transform(
        {
          email: 'admin@gogocash.co',
          password: 'secret',
          remember_me: true,
        },
        metadata,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
