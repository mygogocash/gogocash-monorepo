# Do not spread brand-shell spacing into the app theme

- Lesson: Read shared spacing and radii off `brandSpacing` and `brandRadii` one key at a time. `brandSpacing` also has `section` and `shell`, which the app theme does not export, and the app keeps `homeStackGap` between `sm` and `md`. A spread adds those keys and moves the app-only key.
- Why: Slice 2 of #3347 must keep the theme's keys, values and order. Spreading the brand-shell object would change the token shape with no screen asking for `section` or `shell`. The same trap applies to text sizes, where the brand-shell ladder and the app ladder are not the same keys.
- Source: #3347
