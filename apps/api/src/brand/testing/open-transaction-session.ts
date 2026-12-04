/**
 * A spec's session stand-in as an open MongoDB transaction (#6464 Part 4):
 * `mongoTokenFor` reads `transaction.isActive`. The field is not enumerable,
 * so `toEqual` and `toHaveBeenCalledWith` still compare the stand-in by its
 * own fields (`{ id: 'session' }`).
 */
export function openTransactionSession<T extends object>(session: T): T {
  Object.defineProperty(session, 'transaction', {
    value: { isActive: true },
    enumerable: false,
  });
  return session;
}
