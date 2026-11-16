# Await an empty act before a confirm that just enabled

- Lesson: Await `act(async () => {})` before clicking a Confirm that became enabled in the same commit. Stub `@mobile/auth/firebaseSocialLinkAuth` with an import-free module in the render setup, because a mount warm-up fires an unawaited import.
- Why: On #4578 two referral-invite cases could not find `name-inviter-feedback` on the merge ref, and the file passed locally and on a temporary merge with main; react-native-web copies disabled and onPress into its press responder from a passive effect that React runs later. A second failure was EnvironmentTeardownError: firebase/auth imported after teardown from the profile link sections file. Every assertion passed (4,283 tests) and Vitest still counted one unhandled error. A 2-lane by 30 stress run reproduced both (3 of 60) before the fix. The same teardown can still come from unawaited imports in pendingReferral and nativeFirebaseAuthModule.
- Source: #4578
