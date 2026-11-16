# An Android production submit lands as a draft

- Lesson: `eas submit -p android --profile production` lands as a draft because `apps/app/eas.json` sets `releaseStatus` to `draft`. Rolling that draft out is a separate console step, and a second submit cannot change a version code Play has already ingested.
- Why: On 23 Oct 2026 (1.0.11, versionCode 125) none of the non-interactive routes could flip the draft: the Play submit key is held only by EAS, and a non-interactive cloud login could not reauthenticate. Do not search a downloads folder for that key.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
