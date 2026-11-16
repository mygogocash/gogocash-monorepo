# An Expo module that imports expo breaks the Vitest harness

- Lesson: expo-status-bar 58.0.4 imported bare `expo`, which loads Expo.fx, and render setup sets `__DEV__` after mocks import ThemeProvider, so every render file fails to start (420 files, 0 failing tests) because async-require setup reads `__DEV__` at load.
- Why: The unit suite also fails because Node rejects the extensionless import in `ImportMetaRegistry.js`. Stub `expo` in both `apps/app/vitest.config.ts` and `vitest.render.config.ts`, and run the app coverage suite before pushing an Expo module bump.
- Source: #5161
