# EAS hooks run only from the app package

- Lesson: EAS runs `eas-build-pre-install` only from the package.json next to `apps/app/eas.json`, with cwd `apps/app`, and never walks to the repo root.
- Why: The root hook that upgrades npm and runs `validateProductionMobileBuildEnv` has never run on a cloud build, a Depot local build, or a GitHub macOS local build. Wiring that validator into `apps/app` as it stands would fail every production build, so test a hook by running it from `apps/app`.
- Source: #5161
