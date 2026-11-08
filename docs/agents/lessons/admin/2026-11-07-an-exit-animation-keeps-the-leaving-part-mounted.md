# An exit animation keeps the leaving part mounted: make it inert, move focus out, and skip it when nothing moves

- Lesson: A kit part that leaves through `AnimatePresence` stays mounted and keeps running its own effects; give it `inert` as a prop (an effect is too late: a child's effect focuses first), hand focus back in the close effect and `blur()` what is still inside, and draw it through `KitPresence` so it unmounts in the same render when motion is off. Key a dialog per opening so one reopened while the last leaves starts fresh.
- Why: Held conversions' "re-read drops the row" test went red: its decision's answer line took focus inside the leaving panel and the page never caught focus on the body; a frame sheet reopened mid-exit re-entered the old instance with a stale "link followed" ref.
- Source: #5709 (M2)
