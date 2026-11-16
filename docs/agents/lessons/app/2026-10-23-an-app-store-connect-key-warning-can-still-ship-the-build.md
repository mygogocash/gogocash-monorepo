# An App Store Connect key warning can still ship the build

- Lesson: A non-interactive eas build -p ios --profile production warning about the App Store Connect API key only skips Apple-side profile validation. Check that the build and the submit actually finished.
- Why: On 23 Oct 2026 that warning printed, and build 1.0.11 (47) and the submit still succeeded.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
