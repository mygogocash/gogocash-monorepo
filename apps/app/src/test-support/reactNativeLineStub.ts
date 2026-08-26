/**
 * Node/happy-dom stand-in for `@xmartlabs/react-native-line`.
 * The real default export calls TurboModuleRegistry.getEnforcing('LineLogin').
 * Throw on evaluate so an accidental static import fails the suite, matching
 * the Facebook package-root isolation bar.
 */
throw new Error("LINE package root must not be evaluated");
