# happy-dom's Web Animations break `motion`; its blur() refused a disabled control

- Lesson: `apps/admin/vitest.setup.ts` removes happy-dom's `Element.animate`, so `motion` animates frame by frame on rAF; drive a first frame with `fireEvent.click` on a focused opener and read inline styles before any frame runs. happy-dom's own `blur()` ignores a focused control the page turned off, where a browser lets go of it; the setup now wraps `blur()` to behave like a browser (pinned in `MotionRoot.test.tsx`, review round 3 of PR #5748), so do not work around it in a test.
- Why: happy-dom rejects a cancelled animation's `finished` promise unhandled (vitest fails the run) and never finishes a transform; `fireEvent.click` does not focus the button, so a test of "focus back on the opener" fails for the wrong reason without `focus()` first.
- Source: #5709 (M2), review round 3 of PR #5748 (the blur wrapper)
