import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { GetWithdrawTransactionsDTO } from './create-withdraw.dto';

async function invalidFields(raw: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(
    plainToInstance(GetWithdrawTransactionsDTO, raw),
  );
  return errors.map((error) => error.property);
}

describe('GetWithdrawTransactionsDTO (GET /withdraw query)', () => {
  it('accepts no params at all: the support picker sends none', async () => {
    expect(await invalidFields({})).toEqual([]);
  });

  it('accepts page and limit as query-string numbers', async () => {
    expect(
      await invalidFields({ page: '2', limit: '10', search: 'kbank' }),
    ).toEqual([]);
  });

  it.each([
    [{ limit: '0' }, 'limit'],
    [{ limit: '51' }, 'limit'],
    [{ limit: '2.5' }, 'limit'],
    [{ page: '0' }, 'page'],
    [{ search: 'x'.repeat(101) }, 'search'],
  ])('rejects %j on %s', async (raw, field) => {
    expect(await invalidFields(raw)).toEqual([field]);
  });
});
