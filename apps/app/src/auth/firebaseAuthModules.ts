/**
 * Every module that imports the Firebase JS SDK, behind one async boundary.
 *
 * Load these only through `loadFirebaseAuth.ts`, never with a direct
 * `import()` of an individual module. Expo's web serializer moves any module
 * that two async chunks share into `__common.js`, which `index.html` loads
 * eagerly with the entry chunk. Separate `import()` targets that each reach the
 * SDK would put the whole SDK back on the /login critical path; a single target
 * keeps it in one chunk that loads on first use.
 */
export * as emailPasswordAuth from "@mobile/auth/emailPasswordAuth";
export * as firebaseClient from "@mobile/auth/firebaseClient";
export * as firebasePhoneAuth from "@mobile/auth/firebasePhoneAuth";
export * as firebaseSocialAuth from "@mobile/auth/firebaseSocialAuth";
export * as firebaseSocialLinkAuth from "@mobile/auth/firebaseSocialLinkAuth";
