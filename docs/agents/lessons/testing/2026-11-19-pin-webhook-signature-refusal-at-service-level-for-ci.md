# Give each webhook signature check a CI-run service-level refusal test

- Lesson: Add a CI-run service-level refusal test for every webhook signature check rather than relying solely on recorded MongoDB steps.
- Why: CI skips replica-set recorded specs, so dropping `verifyFacebookMessengerSignature` in `#6793` passed every CI spec on both `main` and head and failed only on recorded steps 67-69.
- Source: #6793 (6793-afb7418)
