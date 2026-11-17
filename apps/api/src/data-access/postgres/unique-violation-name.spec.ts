import { uniqueViolationName } from './unique-violation-name';

/**
 * The real shapes are proven by the contract runs of each row adapter on a
 * real unique violation. These are the cases that need no server.
 */
describe('uniqueViolationName', () => {
  const driverError = (index: unknown) =>
    Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: {
            originalCode: '23505',
            kind: 'UniqueConstraintViolation',
            constraint: { index },
          },
        },
      },
    });

  it('reads the name from the driver-adapter error Prisma puts at meta', () => {
    expect(uniqueViolationName(driverError('uniq_point_idempotency_key'))).toBe(
      'uniq_point_idempotency_key',
    );
  });

  it('reads the name from the constraint field of a bare driver error', () => {
    expect(
      uniqueViolationName(
        Object.assign(new Error('x'), { constraint: 'uniq_x' }),
      ),
    ).toBe('uniq_x');
  });

  it.each([
    ['an error that names none', new Error('boom')],
    ['undefined', undefined],
    ['a string', 'constraint uniq_point_idempotency_key'],
    [
      'a constraint that is not a string',
      Object.assign(new Error('x'), { constraint: 5 }),
    ],
    ['an index that is not a string', driverError(5)],
    [
      'fields and no index',
      {
        code: 'P2010',
        meta: {
          driverAdapterError: {
            cause: { constraint: { fields: ['user_id', 'day_key'] } },
          },
        },
      },
    ],
    [
      'a message that only ends with a constraint name, with no 23505',
      new Error('x, constraint uniq_point_idempotency_key'),
    ],
    [
      'a 23505 message that ends with a constraint name (text is never read)',
      new Error(
        'a statement failed: 23505 (class 23), constraint uniq_point_idempotency_key',
      ),
    ],
    [
      'a Prisma-style message that ends in a backtick',
      new Error(
        'Invalid `prisma.$executeRaw()` invocation: Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint "uniq_point_idempotency_key"`',
      ),
    ],
  ])(
    "gives no name for %s, so it is not any table's duplicate",
    (_label, error) => {
      expect(uniqueViolationName(error)).toBeUndefined();
    },
  );
});
