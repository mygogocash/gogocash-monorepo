# React Native has no backdropFilter

- Lesson: Treat `backdropFilter` in `apps/app` as web-only. On iOS and Android, branch to a solid surface, or to `expo-blur` with the target that SDK requires, and prove the glass on a device.
- Why: On 23 Oct 2026 the design-guide dock set `backdropFilter: "blur(18px)"` over 52% white. React Native 0.88 has no `backdropFilter` in the style types or the native renderers, so the dock was a translucent tint and page text showed through it. Web and happy-dom still looked right.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
