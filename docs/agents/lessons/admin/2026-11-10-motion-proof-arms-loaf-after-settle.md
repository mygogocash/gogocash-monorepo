# a motion proof arms long frames after the page has settled

- Lesson: Record long-animation-frame only after the route has settled and the interaction is about to start. Do not arm it from navigation. Wait for finite document.getAnimations() before reading entries. Cancel infinite animations and hide the caret before comparing a reduced-motion screenshot to that settled end state. Chromium only emits a long animation frame that has already crossed about 50 ms, so an empty list means none crossed that line. A browser without the entry type is a fallback note, not a pass.
- Why: next dev compiles and hydrates on the first visit, and those frames are far over 50 ms even when the motion itself is short. The loading sheen repeats forever, so a screenshot taken while it runs cannot match a settled frame. Reduced motion still fades for 120 ms; the proof waits that fade out, then compares pixels.
- Source: #5709
