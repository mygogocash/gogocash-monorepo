/**
 * The error a call throws before it returns.
 *
 * A guard whose store answers synchronously (the in-memory rate limit store,
 * a role guard whose permission read is synchronous) refuses by throwing, so a
 * test reads the refusal here instead of in a try/catch that a returned value
 * would slip past. When the call returns, this throws: a returned promise
 * means the refusal became asynchronous, and the test has to await it.
 */
export function thrownBy(call: () => unknown): unknown {
  let returned: unknown;
  try {
    returned = call();
  } catch (error) {
    return error;
  }
  if (returned instanceof Promise) {
    // Settle it here, so the test fails on the error below and not on an
    // unhandled rejection that ends the Jest worker.
    void returned.catch(() => undefined);
    throw new Error(
      'expected a synchronous throw, but the call returned a promise: await it instead',
    );
  }
  throw new Error(
    `expected a synchronous throw, but the call returned ${String(returned)}`,
  );
}
