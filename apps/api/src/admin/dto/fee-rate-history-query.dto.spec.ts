import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { FeeRateHistoryQueryDto } from './fee-rate-history-query.dto';

const errorsFor = (query: Record<string, unknown>) =>
  validateSync(plainToInstance(FeeRateHistoryQueryDto, query), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((error) => error.property);

describe('FeeRateHistoryQueryDto', () => {
  it('accepts no query and a page and limit in range', () => {
    expect(errorsFor({})).toEqual([]);
    expect(errorsFor({ page: '3', limit: '50' })).toEqual([]);
  });

  it('refuses a page below 1 and a limit above 50', () => {
    expect(errorsFor({ page: '0' })).toEqual(['page']);
    expect(errorsFor({ limit: '51' })).toEqual(['limit']);
    expect(errorsFor({ limit: '2.5' })).toEqual(['limit']);
  });

  it('refuses a parameter it does not know', () => {
    expect(errorsFor({ action: 'withdraw.approved' })).toEqual(['action']);
  });
});
