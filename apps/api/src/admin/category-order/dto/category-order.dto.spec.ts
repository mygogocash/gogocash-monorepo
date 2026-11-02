import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SaveCategoryOrderDto } from './category-order.dto';

describe('SaveCategoryOrderDto (#4216)', () => {
  it('accepts a non-empty string id list', async () => {
    const dto = plainToInstance(SaveCategoryOrderDto, {
      order: ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'],
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('rejects a missing, empty, or non-string order with the contract pipe words', async () => {
    const missing = await validate(
      plainToInstance(SaveCategoryOrderDto, { order: undefined }),
    );
    const empty = await validate(
      plainToInstance(SaveCategoryOrderDto, { order: [] }),
    );
    const badItem = await validate(
      plainToInstance(SaveCategoryOrderDto, { order: [1, 'ok'] }),
    );

    const messages = (errors: Awaited<ReturnType<typeof validate>>) =>
      errors.flatMap((error) => Object.values(error.constraints ?? {}));

    expect(messages(missing)).toEqual(
      expect.arrayContaining([
        'each value in order must be a string',
        'order should not be empty',
        'order must be an array',
      ]),
    );
    expect(messages(empty)).toContain('order should not be empty');
    expect(messages(badItem)).toContain('each value in order must be a string');
  });
});
