# Wire analytics stand-ins with useRecordedApp standIns, not a parallel Global module

- Lesson: When a recorded spec pins `AnalyticsService.capture`, pass `standIns: [[AnalyticsModule, AnalyticsStandInModule]]` to `useRecordedApp` and keep only the module under test in `modules`. A separate `@Global()` provider does not override `AnalyticsModule` that `GototrackModule` imports, so recordings stay `[]` while production analytics runs.
- Why: #6890 F6 — all 40 recordings had empty `AnalyticsService.capture` until `overrideModule` replaced the real analytics module.
- Source: #6890 fix round 1