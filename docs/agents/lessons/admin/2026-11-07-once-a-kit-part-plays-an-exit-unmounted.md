# Once a kit part plays an exit, "unmounted" no longer means "closed": read useKitPartOpen and test in a loaded MotionRoot

- Lesson: When a kit part's body stays mounted for its exit, code in the body that marks itself closed in an unmount cleanup (a `mounted` ref, a query dropped by `gcTime: 0`) reads `useKitPartOpen()` from `src/redesign/ui/MotionRoot.tsx` instead, and a read it owns stops and is dropped at the close (`enabled: open` plus `removeQueries({ type: "inactive" })`). Run the page's outcome tests twice, once inside a loaded `MotionRoot` (`describe.each` with `MotionReadyProbe` and `waitForMotion`).
- Why: Held conversions filed a "may have been saved" answer that landed within the 200 ms slide out as said in the panel, so it showed nowhere once the row was opened again, and a reopen within the exit reused the closing panel's preview; every page test ran without motion, so the green suite never saw it.
- Source: #5709 (M2), review round 3 of PR #5748 (M1)
