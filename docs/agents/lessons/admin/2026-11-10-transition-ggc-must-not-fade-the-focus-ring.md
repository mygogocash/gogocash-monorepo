# transition-ggc must not fade the focus ring

- Lesson: `transition-ggc` must not list `outline-color`. A press recipe that uses it would fade `focus-visible:outline-ggc-focus`, so the ring shows up late. Colour and opacity stay on the list; the ring does not.
- Why: M3 put the documented press class on buttons, tabs, toggles and the rail. The shared utility included `outline-color` on both the base list and the reduced-motion list, and the CSS test did not name that property, so the delay was invisible until a focused control was pressed.
- Source: #5709 (M3)
