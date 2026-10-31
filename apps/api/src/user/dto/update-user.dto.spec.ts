import { ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { UpdateUserDto } from './update-user.dto';

describe('UpdateUserDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = {
    type: 'body' as const,
    metatype: UpdateUserDto,
    data: '',
  };

  /**
   * Collection of `id_card` / `passport` was withdrawn, but production app
   * builds still POST them from Personal Information. The global pipe is
   * `forbidNonWhitelisted: true`, so dropping the fields from the DTO 400s the
   * *whole* profile save — username, address, birthdate included.
   *
   * The pipe must accept the keys. `SELF_EDITABLE_PROFILE_FIELDS` is what
   * stops them landing on the document.
   */
  it.each(['id_card', 'passport'])(
    'accepts withdrawn identity field %s so an old client does not 400 the profile save',
    async (field) => {
      const transformed = (await pipe.transform(
        { username: 'alice', [field]: '1234567890123' },
        metadata,
      )) as UpdateUserDto;

      expect(transformed.username).toBe('alice');
      expect(transformed).toHaveProperty(field, '1234567890123');
    },
  );

  it('accepts address so an old client does not 400 the profile save (#4655: the service drops it)', async () => {
    const transformed = (await pipe.transform(
      { username: 'alice', address: `0x${'b'.repeat(40)}` },
      metadata,
    )) as UpdateUserDto;

    expect(transformed.username).toBe('alice');
    expect(transformed).toHaveProperty('address', `0x${'b'.repeat(40)}`);
  });

  it('still 400s a genuinely unknown property', async () => {
    await expect(
      pipe.transform({ username: 'alice', privilege: 'premium' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
  });
});
