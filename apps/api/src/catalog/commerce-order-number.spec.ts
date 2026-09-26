import { CommerceService } from './commerce.service';

/**
 * Order numbers keep their `GGC-<epoch ms>-<6 x [0-9A-Z]>` shape; the random
 * suffix comes from the crypto generator, not `Math.random`.
 */
describe('CommerceService order numbers', () => {
  const createOrderNumber = (): string =>
    (
      CommerceService.prototype as unknown as {
        createOrderNumber: () => string;
      }
    ).createOrderNumber.call({});

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the GGC-<timestamp>-<6 base36 chars> format', () => {
    const before = Date.now();
    const orderNumber = createOrderNumber();
    const after = Date.now();

    expect(orderNumber).toMatch(/^GGC-\d{13}-[0-9A-Z]{6}$/);
    const stamp = Number(orderNumber.split('-')[1]);
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThanOrEqual(after);
  });

  it('does not draw the suffix from Math.random', () => {
    const spy = jest.spyOn(Math, 'random');

    createOrderNumber();

    expect(spy).not.toHaveBeenCalled();
  });

  it('produces distinct suffixes across calls', () => {
    const suffixes = new Set(
      Array.from({ length: 200 }, () => createOrderNumber().split('-')[2]),
    );

    expect(suffixes.size).toBeGreaterThan(195);
  });
});
