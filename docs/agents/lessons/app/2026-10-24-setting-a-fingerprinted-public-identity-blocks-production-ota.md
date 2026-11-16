# Setting a fingerprinted public identity blocks every production OTA

- Lesson: Land the approved SHA-256 in `scripts/validate-production-mobile-ota-env.mjs` and ship that through production before setting a fingerprinted public identity in the EAS production environment.
- Why: On 24 Oct 2026, setting `EXPO_PUBLIC_FACEBOOK_APP_ID` made the next `npm run mobile:ota:production` fail preflight: the approved fingerprint was required. The command printed no values. Deleting the variable unblocked the publish.
- Source: #6655 (this PR), coordinator's notes, 24 Oct
