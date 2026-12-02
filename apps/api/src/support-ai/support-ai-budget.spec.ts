import { costMicros, monthlyCapMicros, storeBudget } from './support-ai-budget';
import type { SupportAiStorePort } from './support-ai-store.port';

function store(spent: number) {
  return {
    monthSpendMicros: jest.fn().mockResolvedValue(spent),
    addSpendMicros: jest.fn().mockResolvedValue(undefined),
  } as unknown as SupportAiStorePort & {
    monthSpendMicros: jest.Mock;
    addSpendMicros: jest.Mock;
  };
}

describe('support AI budget', () => {
  it('caps at the approved $50 unless a sane whole-dollar cap is set', () => {
    expect(monthlyCapMicros({})).toBe(50_000_000);
    expect(monthlyCapMicros({ SUPPORT_AI_MONTHLY_CAP_USD: '20' })).toBe(
      20_000_000,
    );
    for (const bad of ['0', '-5', '50.5', '5000', 'lots', '']) {
      expect(monthlyCapMicros({ SUPPORT_AI_MONTHLY_CAP_USD: bad })).toBe(
        50_000_000,
      );
    }
  });

  it('counts cost in whole micro-dollars, rounded up', () => {
    expect(costMicros(0.007)).toBe(7000);
    expect(costMicros(0.0000001)).toBe(1);
    expect(costMicros(0)).toBe(0);
    expect(costMicros(Number.NaN)).toBe(0);
  });

  it('allows spending below the cap and refuses at it, per Bangkok month', async () => {
    const now = () => new Date('2026-12-02T03:00:00Z');
    expect(
      await storeBudget(store(49_999_999), now, 50_000_000).canSpend(),
    ).toBe(true);
    const full = store(50_000_000);
    expect(await storeBudget(full, now, 50_000_000).canSpend()).toBe(false);
    expect(full.monthSpendMicros).toHaveBeenCalledWith('2026-12');
  });

  it('records each call in the month it happened, never a zero', async () => {
    const s = store(0);
    const budget = storeBudget(s, () => new Date('2026-11-30T18:00:00Z'));
    await budget.record(0.0123);
    await budget.record(0);
    expect(s.addSpendMicros).toHaveBeenCalledTimes(1);
    expect(s.addSpendMicros).toHaveBeenCalledWith('2026-12', 12300);
  });
});
