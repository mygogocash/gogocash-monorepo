/*
 * Test double for react-native-worklets, beside reanimatedStub: in tests there
 * is no UI thread, so scheduling a function onto the React Native runtime just
 * calls it.
 */
export function scheduleOnRN<Args extends unknown[]>(fn: (...args: Args) => void, ...args: Args): void {
  fn(...args);
}
