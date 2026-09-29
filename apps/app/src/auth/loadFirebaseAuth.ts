/**
 * Lazy loaders for the modules that import the Firebase JS SDK. They all share
 * one `import()` target (see firebaseAuthModules.ts for why that matters), so
 * the SDK loads once, on first use, in a chunk of its own.
 */
type FirebaseAuthModules = typeof import("@mobile/auth/firebaseAuthModules");

function loadFirebaseAuthModules(): Promise<FirebaseAuthModules> {
  return import("@mobile/auth/firebaseAuthModules");
}

export type FirebasePhoneAuthModule = FirebaseAuthModules["firebasePhoneAuth"];

export async function loadEmailPasswordAuth(): Promise<
  FirebaseAuthModules["emailPasswordAuth"]
> {
  return (await loadFirebaseAuthModules()).emailPasswordAuth;
}

export async function loadFirebaseClient(): Promise<FirebaseAuthModules["firebaseClient"]> {
  return (await loadFirebaseAuthModules()).firebaseClient;
}

export async function loadFirebasePhoneAuth(): Promise<FirebasePhoneAuthModule> {
  return (await loadFirebaseAuthModules()).firebasePhoneAuth;
}

export async function loadFirebaseSocialAuth(): Promise<
  FirebaseAuthModules["firebaseSocialAuth"]
> {
  return (await loadFirebaseAuthModules()).firebaseSocialAuth;
}

export async function loadFirebaseSocialLinkAuth(): Promise<
  FirebaseAuthModules["firebaseSocialLinkAuth"]
> {
  return (await loadFirebaseAuthModules()).firebaseSocialLinkAuth;
}
