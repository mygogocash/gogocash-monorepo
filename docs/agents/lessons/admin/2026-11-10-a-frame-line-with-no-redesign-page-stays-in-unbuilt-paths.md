# A frame menu line with no redesign page stays hidden under every mix

- Lesson: Keep a frame menu or palette line whose route has no built redesign page in `UNBUILT_PATHS` in `frameNav.ts`, so it stays hidden under every piece mix including `all`. Move it to `PIECE_GATED_PATHS` only once the page exists.
- Why: Cash flow's route still rendered nothing with `all` on, so the line opened a blank page in the first production mix click-through.
- Source: #6037 review round 1 (High)
