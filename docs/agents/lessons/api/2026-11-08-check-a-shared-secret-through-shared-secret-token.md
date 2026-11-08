# Check a shared secret through shared-secret-token, and sweep by timingSafeEqual

- Lesson: For any route or header checked against a configured secret, call `requireSharedSecret` (trimmed, fails closed, warns once per process) and `sharedSecretMatches` (SHA-256 digests through one `timingSafeEqual`) from `apps/api/src/common/shared-secret-token.ts`, pin it with `describeSharedSecretGuard` from `src/test-support/shared-secret-guard-cases.ts` (the spec mocks `crypto` itself), and grep `timingSafeEqual` for siblings before calling the class fixed.
- Why: A length check before `timingSafeEqual` tells a caller the secret's length, an untrimmed secret refuses a pasted value, and an error log per anonymous request floods alerts. The #5886 review named two postback guards, but the Involve postback guard, the Involve AI key guard and the Cloudflare edge-secret check had the same length check.
- Source: #5862 (#5886 review L2 and L3)
