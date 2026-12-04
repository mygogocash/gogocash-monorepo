import { thrownBy } from './thrown-by';

describe('thrownBy', () => {
  it('returns the error the call throws', () => {
    const refusal = new Error('refused');

    expect(
      thrownBy(() => {
        throw refusal;
      }),
    ).toBe(refusal);
  });

  it('throws, naming the value, when the call returns instead', () => {
    expect(() => thrownBy(() => true)).toThrow(
      'expected a synchronous throw, but the call returned true',
    );
  });

  it('throws when the call returns a promise, and settles its rejection', async () => {
    expect(() =>
      thrownBy(() => Promise.reject(new Error('refused later'))),
    ).toThrow('the call returned a promise: await it instead');
    // Jest fails the running test when a rejection goes unhandled while it
    // runs; a listener added here would never be called. Node reports one
    // after the microtasks of its turn, so two turns of the event loop keep
    // this test running until then: without the settle in thrownBy, this
    // test fails with 'refused later'.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  });
});
