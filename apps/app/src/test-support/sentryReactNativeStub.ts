// Test stub for @sentry/react-native used by the unit and render-test configs. The real
// package statically imports the Flow-typed `react-native` package, which the render
// harness aliases to react-native-web for app code — but @sentry/react-native is an
// externalized dependency, so Node (not Vite) resolves its internal `react-native`
// import, bypassing the alias and loading the real RN. That reaches
// react-native/Libraries/Promise.js, whose extensionless `import 'promise/setimmediate/
// es6-extensions'` the externalized-ESM resolver cannot resolve ("Cannot find module
// .../promise/setimmediate/es6-extensions"). Stubbing the package at the seam keeps the
// real @mobile/observability/client source under test while severing the un-aliased RN
// path — the same approach used for posthog-react-native, react-native-svg, et al.
//
// Only @mobile/observability/client imports this package. Runtime calls are
// init/setUser/captureException/captureMessage (ErrorEvent is type-only and
// stripped; `tsc` still resolves the real package's types). All are no-ops
// here: render mounts never start Sentry. Never bundled into the app.

export function init(_options?: unknown): void {}

export function setUser(_user: unknown): void {}

export function captureException(
  _error?: unknown,
  _captureContext?: unknown,
): string {
  return "test-event-id";
}

export function captureMessage(
  _message?: string,
  _captureContext?: unknown,
): string {
  return "test-event-id";
}

export default { init, setUser, captureException, captureMessage };
