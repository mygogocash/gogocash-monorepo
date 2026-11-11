import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';

import { UpdateAuthProviderAvailabilityDto } from 'src/auth-provider-availability/dto/update-auth-provider-availability.dto';
import { UpdateUserDto } from 'src/user/dto/update-user.dto';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './validation-pipe.options';

/*
 * #5247: the premise behind every "test the value, never the presence" rule in
 * apps/api, pinned on its own so the specs that depend on it cannot go quietly
 * vacuous.
 *
 * swc (the build and the jest transform share one jsc config) declares each
 * class field as an own property set to `undefined`. The global ValidationPipe
 * runs with `transform: true`, so a @Body() DTO reaching a service is a class
 * instance on which every field its class body declares is an own property, even
 * when the client did not send it. `in`, `hasOwnProperty`, `Object.keys` and a
 * spread read those as "sent".
 *
 * If this spec fails because the transform stopped defining fields, the rule has
 * changed: re-read the #5247 specs before deleting any of them.
 */

const has = (value: object, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key);

describe('swc declares every DTO field as an own property (#5247)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = <T>(body: unknown, metatype: new () => T) =>
    pipe.transform(body, { type: 'body', metatype, data: '' }) as Promise<T>;

  it('a class field with no initializer is an own property set to undefined', () => {
    class Probe {
      declared?: string;
    }

    const probe = new Probe();

    expect(has(probe, 'declared')).toBe(true);
    expect(probe.declared).toBeUndefined();
  });

  it('a body that sends one platform still yields an instance, and nested instances, that carry every declared key', async () => {
    const dto = await transform(
      { ios: { google: true } },
      UpdateAuthProviderAvailabilityDto,
    );

    expect(Object.keys(dto).sort()).toEqual([
      'android',
      'ios',
      'miniapp',
      'web',
    ]);
    expect(dto.android).toBeUndefined();
    expect(Object.keys(dto.ios).sort()).toEqual([
      'apple',
      'facebook',
      'google',
      'line',
      'telegram',
    ]);
    expect(dto.ios.apple).toBeUndefined();
  });

  it('a field inherited through PartialType(Base) is not an own property, only the ones the class body declares', async () => {
    const dto = await transform({ username: 'alice' }, UpdateUserDto);

    // Declared in UpdateUserDto itself.
    expect(Object.keys(dto).sort()).toEqual([
      'consent',
      'data',
      'id_card',
      'passport',
      'username',
    ]);
    // Declared in CreateUserDto: PartialType copies initialised values only.
    expect(has(dto, 'zip')).toBe(false);
  });
});
