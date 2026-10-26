import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import { NotNegativeMaxCap, assertMaxCapNotNegative } from './negative-max-cap';

class CapProbe {
  @NotNegativeMaxCap()
  max_cap?: unknown;
}

describe('assertMaxCapNotNegative (#2837)', () => {
  it.each([
    [-5],
    [-0.01],
    [-Infinity],
    ['-5'],
    [' -5 '],
    ['-1e3'],
    ['-Infinity'],
  ])('throws for %p, with the label in the message', (value) => {
    expect(() => assertMaxCapNotNegative(value, 'Max cap')).toThrow(
      BadRequestException,
    );
    expect(() => assertMaxCapNotNegative(value, 'Max cap')).toThrow(
      'Max cap cannot be negative',
    );
    expect(() => assertMaxCapNotNegative(value, 'Upsize Max cap')).toThrow(
      'Upsize Max cap cannot be negative',
    );
  });

  it.each([
    [undefined],
    [null],
    [''],
    ['   '],
    ['undefined'],
    [0],
    [-0],
    ['0'],
    [12.5],
    ['12.5'],
    [NaN],
    ['abc'],
    [['-5']],
  ])('does not throw for %p', (value) => {
    expect(() => assertMaxCapNotNegative(value, 'Max cap')).not.toThrow();
  });
});

describe('NotNegativeMaxCap (#2837)', () => {
  it('reports notNegativeMaxCap with the property message for a negative string', async () => {
    const errors = await validate(
      Object.assign(new CapProbe(), { max_cap: '-5' }),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toEqual({
      notNegativeMaxCap: 'max_cap cannot be negative',
    });
  });

  it('reports nothing for a blank string', async () => {
    await expect(
      validate(Object.assign(new CapProbe(), { max_cap: '' })),
    ).resolves.toHaveLength(0);
  });
});
