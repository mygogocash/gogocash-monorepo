# list motion style stays outside the live region

- Lesson: `ListMotionStyle` sits outside `role="status"` and `role="alert"`. The shimmer overlay is `aria-hidden`. A stylesheet inside the live region is walked as words, and a screen reader would speak the CSS with the label.
- Why: M4 put the style tag inside the status line. happy-dom does not hoist `<style>` to the document head, so the contrast walker treated the keyframes as copy and demanded a text colour. The status text has to stay the label alone.
- Source: #5709 (M4)
