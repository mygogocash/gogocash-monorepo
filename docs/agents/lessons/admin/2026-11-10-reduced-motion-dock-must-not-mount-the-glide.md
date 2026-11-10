# a reduced-motion dock must not mount the glide

- Lesson: While reduced motion is on, the phone dock must not mount the indicator glide. Paint the accent pill on the current button. `MotionConfig reducedMotion="user"` drops transforms, so `transition={{ duration: 0 }}` leaves `transform: none` and the pill stays on the first slot.
- Why: M3 tried a duration-0 spring for reduced motion. happy-dom with `stubMedia({ reduced: true })` kept the mover at `none` after the current item changed from Home to Money, and motion logged that reduced motion was on.
- Source: #5709 (M3)
